import hashlib
import json
import os
import re
import secrets
import sqlite3
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

import bcrypt
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from database import DB_PATH, SESSION_TTL_DAYS, init_database, seed_products

WEB_DIR = Path(__file__).parent.parent / "web"
COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "false").lower() in ("1", "true", "yes")

DEMO_USERNAME = os.environ.get("DEMO_USERNAME", "testuser")
DEMO_PASSWORD = os.environ.get("DEMO_PASSWORD", "test123")

MAX_QTY = 99  # потолок количества одного товара, такой же, как в корзине на сайте
MAX_ORDER_LINES = 100
CANCEL_MESSAGE = "Заказ отменён. Чтобы вернуть деньги, позвоните в поддержку: +7 (812) 123-45-67."
USERNAME_RE = re.compile(r"^[A-Za-zА-Яа-яЁё0-9_]{2,12}$")
# Домен: метки через точку, последняя метка от 2 символов (a@b. и a@b..com не проходят)
EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)*\.[^\s@.]{2,}$")


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def parse_utc_datetime(value: str) -> datetime:
    dt = datetime.fromisoformat(str(value))
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def ensure_demo_user(conn):
    """Создаёт тестового пользователя, если его ещё нет. В базу пишется только хеш пароля."""
    cursor = conn.cursor()
    cursor.execute("SELECT id FROM users WHERE username = ?", (DEMO_USERNAME,))
    if cursor.fetchone():
        return
    hashed = bcrypt.hashpw(DEMO_PASSWORD.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
    cursor.execute(
        "INSERT INTO users (username, email, hashed_password) VALUES (?, ?, ?)",
        (DEMO_USERNAME, f"{DEMO_USERNAME}@example.com", hashed),
    )
    conn.commit()


@asynccontextmanager
async def lifespan(app: FastAPI):
    conn = init_database()
    try:
        seed_products(conn)
        ensure_demo_user(conn)
        now = datetime.now(timezone.utc)
        cursor = conn.cursor()
        rows = cursor.execute("SELECT token_hash, expires_at FROM sessions").fetchall()
        expired_hashes = [
            row["token_hash"]
            for row in rows
            if parse_utc_datetime(row["expires_at"]) <= now
        ]
        if expired_hashes:
            cursor.executemany(
                "DELETE FROM sessions WHERE token_hash = ?",
                [(h,) for h in expired_hashes],
            )
            conn.commit()
    finally:
        conn.close()
    yield


app = FastAPI(title="PC Build API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def get_current_user(request: Request) -> dict:
    token = request.cookies.get("token")
    if not token:
        raise HTTPException(status_code=401, detail="Не авторизован")

    token_hash = hash_token(token)
    now = datetime.now(timezone.utc)

    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT s.user_id, s.expires_at, u.username
            FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ?
            """,
            (token_hash,),
        )
        session = cursor.fetchone()

        if not session:
            raise HTTPException(status_code=401, detail="Сессия не найдена")

        if parse_utc_datetime(session["expires_at"]) <= now:
            cursor.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
            conn.commit()
            raise HTTPException(status_code=401, detail="Срок действия сессии истёк")

        return {"id": session["user_id"], "username": session["username"]}
    finally:
        conn.close()


def row_to_product(row):
    """Приводит строку БД к формату, который ожидает фронтенд."""
    data = dict(row)
    data["shortDesc"] = data.pop("short_desc")
    data["specs"] = json.loads(data["specs"])
    return data


class UserCreate(BaseModel):
    username: str
    email: str
    password: str


class UserLogin(BaseModel):
    username: str
    password: str


class OrderCreate(BaseModel):
    delivery_address: str = ""
    # Покупатель видел предупреждения о совместимости и всё равно хочет оформить заказ
    accept_warnings: bool = False


class CartPayload(BaseModel):
    items: list


class ContactMessage(BaseModel):
    name: str
    email: str
    message: str


def is_valid_email(email: str) -> bool:
    return len(email) <= 254 and bool(EMAIL_RE.match(email))


def validate_password(password: str) -> None:
    if not password.strip():
        raise HTTPException(status_code=400, detail="Пароль не может состоять из пробелов")
    if len(password) < 6:
        raise HTTPException(status_code=400, detail="Пароль должен быть не короче 6 символов")
    # bcrypt учитывает только первые 72 байта, длиннее пароль не принимаем
    if len(password.encode("utf-8")) > 72:
        raise HTTPException(status_code=400, detail="Пароль слишком длинный (не более 72 байт)")


def merge_cart_items(raw_items, allow_empty=False, clamp=False) -> dict:
    """Проверяет позиции корзины и склеивает одинаковые товары. Возвращает {product_id: quantity}.

    clamp=False: сумма больше 99 по одному товару — ошибка 400 (ничего не режем молча).
    clamp=True: используется только при слиянии гостевой корзины с сохранённой, там потолок 99.
    """
    if not isinstance(raw_items, list):
        raise HTTPException(status_code=400, detail="Некорректная корзина")
    if not raw_items and not allow_empty:
        raise HTTPException(status_code=400, detail="Корзина пуста")
    if len(raw_items) > MAX_ORDER_LINES:
        raise HTTPException(status_code=400, detail="Слишком много позиций в заказе")

    merged = {}
    for item in raw_items:
        if not isinstance(item, dict):
            raise HTTPException(status_code=400, detail="Некорректная позиция заказа")
        product_id = item.get("product_id")
        quantity = item.get("quantity", 1)
        if isinstance(product_id, bool) or not isinstance(product_id, int):
            raise HTTPException(status_code=400, detail="Некорректный товар в заказе")
        if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity < 1:
            raise HTTPException(status_code=400, detail="Некорректное количество товара")
        merged[product_id] = merged.get(product_id, 0) + quantity
        if merged[product_id] > MAX_QTY and clamp:
            merged[product_id] = MAX_QTY
        elif merged[product_id] > MAX_QTY:
            raise HTTPException(
                status_code=400,
                detail=f"Одного товара можно заказать не больше {MAX_QTY} шт.",
            )
    return merged



@app.get("/api/products")
def get_products():
    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM products ORDER BY id")
        return [row_to_product(row) for row in cursor.fetchall()]
    finally:
        conn.close()


@app.get("/api/products/{product_id}")
def get_product(product_id: int):
    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute("SELECT * FROM products WHERE id = ?", (product_id,))
        product = cursor.fetchone()
        if not product:
            raise HTTPException(status_code=404, detail="Товар не найден")
        return row_to_product(product)
    finally:
        conn.close()


@app.post("/api/register")
def register(user: UserCreate):
    username = user.username
    email = user.email.strip().lower()

    if len(username) < 2 or len(username) > 12:
        raise HTTPException(status_code=400, detail="Имя должно быть от 2 до 12 символов")
    if not USERNAME_RE.match(username):
        raise HTTPException(status_code=400, detail="Имя может содержать только буквы, цифры и _")
    if not is_valid_email(email):
        raise HTTPException(status_code=400, detail="Некорректный email")
    validate_password(user.password)

    taken_detail = "Пользователь с таким именем или email уже существует"
    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id FROM users WHERE username = ? OR lower(email) = ?",
            (username, email),
        )
        if cursor.fetchone():
            raise HTTPException(status_code=409, detail=taken_detail)

        hashed_password = bcrypt.hashpw(user.password.encode('utf-8'), bcrypt.gensalt()).decode('utf-8')
        try:
            cursor.execute(
                "INSERT INTO users (username, email, hashed_password) VALUES (?, ?, ?)",
                (username, email, hashed_password),
            )
            conn.commit()
        except sqlite3.IntegrityError:
            # Два запроса с одним логином прошли проверку выше одновременно: ловит UNIQUE в базе
            conn.rollback()
            raise HTTPException(status_code=409, detail=taken_detail)
        return {"message": "Пользователь зарегистрирован", "username": username}
    finally:
        conn.close()


@app.post("/api/login")
def login(user: UserLogin, response: Response):
    if len(user.password.encode("utf-8")) > 72:
        raise HTTPException(status_code=401, detail="Неверный логин или пароль")

    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id, username, hashed_password FROM users WHERE username = ?",
            (user.username,),
        )
        db_user = cursor.fetchone()
        if not db_user:
            raise HTTPException(status_code=401, detail="Неверный логин или пароль")
        if not bcrypt.checkpw(user.password.encode('utf-8'), db_user["hashed_password"].encode('utf-8')):
            raise HTTPException(status_code=401, detail="Неверный логин или пароль")

        token = secrets.token_urlsafe(32)
        token_hash = hash_token(token)
        now_dt = datetime.now(timezone.utc)
        expires_dt = now_dt + timedelta(days=SESSION_TTL_DAYS)

        cursor.execute(
            "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
            (token_hash, db_user["id"], now_dt.isoformat(), expires_dt.isoformat()),
        )
        conn.commit()

        response.set_cookie(
            key="token",
            value=token,
            max_age=SESSION_TTL_DAYS * 24 * 60 * 60,
            path="/",
            httponly=True,  # токен недоступен из JavaScript страницы
            samesite="lax",
            secure=COOKIE_SECURE,
        )

        # Токен только в HttpOnly-cookie, в теле ответа его нет
        return {
            "user_id": db_user["id"],
            "username": db_user["username"],
        }
    finally:
        conn.close()


@app.post("/api/logout")
def logout(request: Request, response: Response):
    token = request.cookies.get("token")
    if token:
        token_hash = hash_token(token)
        conn = get_db()
        try:
            cursor = conn.cursor()
            cursor.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
            conn.commit()
        finally:
            conn.close()

    response.delete_cookie(
        key="token", path="/", httponly=True, samesite="lax", secure=COOKIE_SECURE
    )
    return {"message": "Выход выполнен"}


@app.get("/api/me")
def me(request: Request):
    """Текущий пользователь по cookie сессии (токен из JavaScript прочитать нельзя)."""
    user = get_current_user(request)
    return {"user_id": user["id"], "username": user["username"]}


@app.post("/api/contact")
def send_contact(msg: ContactMessage):
    name = " ".join(msg.name.split())
    email = msg.email.strip().lower()
    text = msg.message.strip()

    if len(name) < 2 or len(name) > 100:
        raise HTTPException(status_code=400, detail="Введите имя (от 2 до 100 символов)")
    if not is_valid_email(email):
        raise HTTPException(status_code=400, detail="Введите корректный email")
    if len(text) < 10 or len(text) > 2000:
        raise HTTPException(status_code=400, detail="Сообщение должно быть от 10 до 2000 символов")

    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO contact_messages (name, email, message) VALUES (?, ?, ?)",
            (name, email, text),
        )
        conn.commit()
        return {"message": "Сообщение сохранено", "id": cursor.lastrowid}
    finally:
        conn.close()


def read_cart(cursor, user_id: int) -> list:
    """Корзина пользователя: цена и название берутся из каталога, так что всегда актуальны."""
    cursor.execute(
        """
        SELECT p.id, p.name, p.price, p.brand, p.category, p.image, c.quantity
        FROM cart_items c JOIN products p ON p.id = c.product_id
        WHERE c.user_id = ?
        ORDER BY c.id
        """,
        (user_id,),
    )
    return [dict(row) for row in cursor.fetchall()]


def write_cart(cursor, user_id: int, merged: dict) -> None:
    """Полностью заменяет сохранённую корзину. Неизвестный товар — 404, ничего не записывается."""
    for product_id in merged:
        cursor.execute("SELECT 1 FROM products WHERE id = ?", (product_id,))
        if not cursor.fetchone():
            raise HTTPException(status_code=404, detail=f"Товар с id={product_id} не найден")
    cursor.execute("DELETE FROM cart_items WHERE user_id = ?", (user_id,))
    cursor.executemany(
        "INSERT INTO cart_items (user_id, product_id, quantity) VALUES (?, ?, ?)",
        [(user_id, pid, qty) for pid, qty in merged.items()],
    )


def fetch_products(cursor, product_ids) -> list:
    """Товары с характеристиками для проверки совместимости (неизвестные номера пропускаются)."""
    products = []
    for product_id in product_ids:
        cursor.execute(
            "SELECT id, name, category, platform, specs FROM products WHERE id = ?",
            (product_id,),
        )
        row = cursor.fetchone()
        if row:
            product = dict(row)
            product["specs"] = json.loads(product["specs"])
            products.append(product)
    return products


def watts(text) -> int:
    """Наибольшее число перед «Вт» в строке: «125 Вт (базовый), 253 Вт (максимальный)» -> 253."""
    numbers = [int(n) for n in re.findall(r"(\d+)\s*Вт", str(text or ""))]
    return max(numbers) if numbers else 0


def check_compatibility(products: list) -> list:
    """Предупреждения о совместимости сборки. Заказ они не запрещают: решает покупатель."""
    warnings = []
    cpus = [p for p in products if p["category"] == "Процессоры"]
    gpus = [p for p in products if p["category"] == "Видеокарты"]
    boards = [p for p in products if p["category"] == "Материнские платы"]
    rams = [p for p in products if p["category"] == "Оперативная память"]
    psus = [p for p in products if p["category"] == "Блоки питания"]

    # 1. Сокет процессора и платы
    for cpu in cpus:
        cpu_socket = cpu["specs"].get("Сокет")
        for board in boards:
            board_socket = board["specs"].get("Сокет")
            if cpu_socket and board_socket and cpu_socket != board_socket:
                warnings.append(
                    f"Процессор «{cpu['name']}» (сокет {cpu_socket}) не подходит "
                    f"к плате «{board['name']}» (сокет {board_socket}): он не встанет в разъём."
                )

    # 2. Тип памяти: плата и модули
    for board in boards:
        match = re.search(r"DDR\d", str(board["specs"].get("Слоты памяти", "")))
        board_memory = match.group(0) if match else None
        for ram in rams:
            ram_type = ram["platform"]
            if board_memory and ram_type.startswith("DDR") and ram_type != board_memory:
                warnings.append(
                    f"Память «{ram['name']}» ({ram_type}) не подходит "
                    f"к плате «{board['name']}» (слоты {board_memory})."
                )

    # 3. Запас мощности блока питания: процессор (максимум) + видеокарта + 100 Вт на остальное
    if psus and (cpus or gpus):
        load = (
            max((watts(c["specs"].get("TDP")) for c in cpus), default=0)
            + max((watts(g["specs"].get("TDP")) for g in gpus), default=0)
            + 100
        )
        with_headroom = -(-load * 12 // 10)  # нагрузка + 20% запаса, округление вверх
        recommended = max(
            [with_headroom] + [watts(g["specs"].get("Рекомендуемый блок питания")) for g in gpus]
        )
        for psu in psus:
            power = watts(psu["specs"].get("Мощность"))
            if not power:
                continue
            if power < load:
                warnings.append(
                    f"Блока питания «{psu['name']}» ({power} Вт) не хватит: "
                    f"расчётная нагрузка сборки около {load} Вт."
                )
            elif power < recommended:
                warnings.append(
                    f"У блока питания «{psu['name']}» ({power} Вт) мало запаса: "
                    f"при нагрузке около {load} Вт рекомендуется от {recommended} Вт."
                )
    return warnings


@app.post("/api/check-build")
def check_build(payload: CartPayload):
    """Проверка совместимости для корзины на странице (работает и для гостя). Только подсказка."""
    merged = merge_cart_items(payload.items, allow_empty=True, clamp=True)
    conn = get_db()
    try:
        return {"warnings": check_compatibility(fetch_products(conn.cursor(), merged))}
    finally:
        conn.close()


@app.get("/api/cart")
def get_cart(request: Request):
    user = get_current_user(request)
    conn = get_db()
    try:
        return {"items": read_cart(conn.cursor(), user["id"])}
    finally:
        conn.close()


@app.put("/api/cart")
def put_cart(payload: CartPayload, request: Request):
    """Сохраняет корзину целиком (сайт отправляет её после каждого изменения)."""
    user = get_current_user(request)
    merged = merge_cart_items(payload.items, allow_empty=True)
    conn = get_db()
    try:
        cursor = conn.cursor()
        write_cart(cursor, user["id"], merged)
        conn.commit()
        return {"items": read_cart(cursor, user["id"])}
    finally:
        conn.close()


@app.post("/api/cart/merge")
def merge_cart(payload: CartPayload, request: Request):
    """После входа: корзина гостя складывается с сохранённой (потолок 99), неизвестные товары отбрасываются."""
    user = get_current_user(request)
    guest = merge_cart_items(payload.items, allow_empty=True, clamp=True)
    conn = get_db()
    try:
        cursor = conn.cursor()
        saved = {item["id"]: item["quantity"] for item in read_cart(cursor, user["id"])}
        for product_id, quantity in guest.items():
            cursor.execute("SELECT 1 FROM products WHERE id = ?", (product_id,))
            if cursor.fetchone():
                saved[product_id] = min(MAX_QTY, saved.get(product_id, 0) + quantity)
        write_cart(cursor, user["id"], saved)
        conn.commit()
        return {"items": read_cart(cursor, user["id"])}
    finally:
        conn.close()


@app.post("/api/orders")
def create_order(order: OrderCreate, request: Request):
    """Оформляет заказ из сохранённой корзины пользователя и очищает её."""
    user = get_current_user(request)

    address = " ".join(order.delivery_address.split())
    if len(address) < 10:
        raise HTTPException(status_code=400, detail="Укажите адрес доставки: город, улица, дом")
    if len(address) > 300:
        raise HTTPException(status_code=400, detail="Адрес доставки слишком длинный")

    conn = get_db()
    try:
        cursor = conn.cursor()
        items = read_cart(cursor, user["id"])
        if not items:
            raise HTTPException(status_code=400, detail="Корзина пуста")

        # Несовместимая сборка без подтверждения не оформляется; с подтверждением можно
        warnings = check_compatibility(fetch_products(cursor, [i["id"] for i in items]))
        if warnings and not order.accept_warnings:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "compat_warnings",
                    "message": "Сборка может быть несовместима. Подтвердите оформление.",
                    "warnings": warnings,
                },
            )

        cursor.execute(
            "INSERT INTO orders (user_id, delivery_address) VALUES (?, ?)",
            (user["id"], address),
        )
        order_id = cursor.lastrowid

        # Название и цена фиксируются на момент покупки
        cursor.executemany(
            "INSERT INTO order_items (order_id, product_id, quantity, price, product_name) "
            "VALUES (?, ?, ?, ?, ?)",
            [(order_id, i["id"], i["quantity"], i["price"], i["name"]) for i in items],
        )
        cursor.execute("DELETE FROM cart_items WHERE user_id = ?", (user["id"],))

        conn.commit()
        return {"message": "Заказ оформлен", "order_id": order_id}
    finally:
        conn.close()


@app.post("/api/orders/{order_id}/cancel")
def cancel_order(order_id: int, request: Request):
    """Отмена своего заказа, пока он новый. Чужой заказ выглядит как несуществующий (404)."""
    user = get_current_user(request)
    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute(
            "UPDATE orders SET status = 'cancelled' WHERE id = ? AND user_id = ? AND status = 'new'",
            (order_id, user["id"]),
        )
        if cursor.rowcount == 0:
            cursor.execute(
                "SELECT status FROM orders WHERE id = ? AND user_id = ?", (order_id, user["id"])
            )
            if not cursor.fetchone():
                raise HTTPException(status_code=404, detail="Заказ не найден")
            raise HTTPException(status_code=409, detail="Этот заказ уже нельзя отменить")
        conn.commit()
        return {"status": "cancelled", "message": CANCEL_MESSAGE}
    finally:
        conn.close()


@app.get("/api/my-orders")
def get_my_orders(request: Request):
    user = get_current_user(request)

    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT
                o.id AS order_id,
                o.created_at,
                o.delivery_address,
                o.status,
                oi.product_id,
                oi.quantity,
                oi.price,
                COALESCE(NULLIF(oi.product_name, ''), p.name, 'Товар №' || oi.product_id) AS product_name
            FROM orders o
            JOIN order_items oi ON oi.order_id = o.id
            LEFT JOIN products p ON oi.product_id = p.id
            WHERE o.user_id = ?
            ORDER BY o.created_at DESC, o.id DESC, oi.id ASC
        """, (user["id"],))
        rows = cursor.fetchall()
    finally:
        conn.close()

    orders_dict = {}
    for row in rows:
        oid = row["order_id"]
        if oid not in orders_dict:
            orders_dict[oid] = {
                "order_id": oid,
                "created_at": row["created_at"],
                "delivery_address": row["delivery_address"],
                "status": row["status"],
                "items": [],
                "total": 0,
            }

        item_total = row["price"] * row["quantity"]
        orders_dict[oid]["items"].append({
            "product_id": row["product_id"],
            "name": row["product_name"],
            "quantity": row["quantity"],
            "price": row["price"],
            "total": item_total,
        })
        orders_dict[oid]["total"] += item_total

    return list(orders_dict.values())


@app.get("/api/health")
def health():
    return {"status": "ok"}


app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=True)
