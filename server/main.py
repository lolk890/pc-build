import hashlib
import json
import os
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

# Тестовая учётная запись для проверки (значения можно переопределить переменными окружения)
DEMO_USERNAME = os.environ.get("DEMO_USERNAME", "testuser")
DEMO_PASSWORD = os.environ.get("DEMO_PASSWORD", "test123")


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
    # На чистой машине и на бесплатном хостинге (диск обнуляется при перезапуске)
    # база создаётся и заполняется автоматически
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
            "SELECT user_id, expires_at FROM sessions WHERE token_hash = ?",
            (token_hash,),
        )
        session = cursor.fetchone()

        if not session:
            raise HTTPException(status_code=401, detail="Сессия не найдена")

        if parse_utc_datetime(session["expires_at"]) <= now:
            cursor.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
            conn.commit()
            raise HTTPException(status_code=401, detail="Срок действия сессии истёк")

        return {"id": session["user_id"]}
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
    items: list


class ForgotPasswordRequest(BaseModel):
    email: str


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
    # === ВАЛИДАЦИЯ НА СЕРВЕРЕ ===
    if len(user.username) < 2 or len(user.username) > 12:
        raise HTTPException(status_code=400, detail="Имя должно быть от 2 до 12 символов")
    if not all(c.isalnum() or c == '_' for c in user.username):
        raise HTTPException(status_code=400, detail="Имя может содержать только буквы, цифры и _")
    if len(user.password) < 6:
        raise HTTPException(status_code=400, detail="Пароль должен быть не короче 6 символов")
    if "@" not in user.email or "." not in user.email:
        raise HTTPException(status_code=400, detail="Некорректный email")
    # ============================

    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id FROM users WHERE username = ? OR email = ?",
            (user.username, user.email),
        )
        if cursor.fetchone():
            raise HTTPException(status_code=400, detail="Пользователь уже существует")

        hashed_password = bcrypt.hashpw(user.password.encode('utf-8'), bcrypt.gensalt()).decode('utf-8')
        cursor.execute(
            "INSERT INTO users (username, email, hashed_password) VALUES (?, ?, ?)",
            (user.username, user.email, hashed_password),
        )
        conn.commit()
        return {"message": "Пользователь зарегистрирован", "username": user.username}
    finally:
        conn.close()


@app.post("/api/login")
def login(user: UserLogin, response: Response):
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
            samesite="lax",
            secure=COOKIE_SECURE,
        )

        return {
            "token": token,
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

    response.delete_cookie(key="token", path="/", samesite="lax", secure=COOKIE_SECURE)
    return {"message": "Выход выполнен"}


@app.post("/api/forgot-password")
def forgot_password(request: ForgotPasswordRequest):
    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute("SELECT id FROM users WHERE email = ?", (request.email,))
        cursor.fetchone()
        return {
            "message": "Если этот email зарегистрирован, код восстановления отправлен."
        }
    finally:
        conn.close()


@app.post("/api/orders")
def create_order(order: OrderCreate, request: Request):
    user = get_current_user(request)
    if not order.items:
        raise HTTPException(status_code=400, detail="Корзина пуста")

    conn = get_db()
    try:
        cursor = conn.cursor()

        # Проверяем существование всех товаров и фиксируем их актуальную цену
        validated_items = []
        for item in order.items:
            product_id = item.get("product_id")
            quantity = int(item.get("quantity", 1))
            if quantity < 1:
                raise HTTPException(status_code=400, detail="Некорректное количество товара")

            cursor.execute("SELECT price FROM products WHERE id = ?", (product_id,))
            product = cursor.fetchone()
            if not product:
                raise HTTPException(status_code=404, detail=f"Товар с id={product_id} не найден")

            validated_items.append((product_id, quantity, product["price"]))

        # Создаём один заголовок заказа и привязываем к нему все позиции
        cursor.execute("INSERT INTO orders (user_id) VALUES (?)", (user["id"],))
        order_id = cursor.lastrowid

        cursor.executemany(
            "INSERT INTO order_items (order_id, product_id, quantity, price) VALUES (?, ?, ?, ?)",
            [(order_id, pid, qty, price) for pid, qty, price in validated_items],
        )

        conn.commit()
        return {"message": "Заказ оформлен", "order_id": order_id}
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
                oi.product_id,
                oi.quantity,
                oi.price,
                p.name AS product_name
            FROM orders o
            JOIN order_items oi ON oi.order_id = o.id
            JOIN products p ON oi.product_id = p.id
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


# Страницы сайта отдаём с того же адреса, что и API. Монтируем последним,
# чтобы маршруты /api/... имели приоритет.
app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=True)