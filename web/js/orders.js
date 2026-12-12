const API_URL =
  location.protocol === "file:" ||
  (["localhost", "127.0.0.1"].includes(location.hostname) &&
    location.port !== "8000")
    ? "http://localhost:8000"
    : "";

const STATUS_LABELS = { new: "Новый", cancelled: "Отменён" };
const SUPPORT_PHONE = "+7 (812) 123-45-67";

// Безопасная отрисовка карточки заказа с адресом
function renderOrderCard(order, formattedDate, itemsHtml) {
  const status = order.status === "cancelled" ? "cancelled" : "new";

  // Формируем футер (кнопка отмены или текст возврата)
  const footer =
    status === "cancelled"
      ? `<p class="order-refund">Заказ отменён. Чтобы вернуть деньги, позвоните в поддержку: <a href="tel:+78121234567">${SUPPORT_PHONE}</a>.</p>`
      : `<button type="button" class="button-reset btn-cancel-order">Отменить заказ</button>`;

  // Создаем базовую структуру карточки
  const cardDiv = document.createElement("div");
  cardDiv.className = "order-card fade-in";

  // Заголовок заказа
  const headerDiv = document.createElement("div");
  headerDiv.className = "order-header";

  const idSpan = document.createElement("span");
  idSpan.className = "order-id";
  idSpan.textContent = `Заказ №${Number(order.order_id)}`;

  const statusSpan = document.createElement("span");
  statusSpan.className = `order-status order-status-${status}`;
  statusSpan.textContent = STATUS_LABELS[status];

  const dateSpan = document.createElement("span");
  dateSpan.className = "order-date";
  dateSpan.textContent = formattedDate;

  headerDiv.appendChild(idSpan);
  headerDiv.appendChild(statusSpan);
  headerDiv.appendChild(dateSpan);

  // Блок адреса доставки (БЕЗОПАСНАЯ ВСТАВКА)
  if (order.delivery_address) {
    const addressP = document.createElement("p");
    addressP.className = "order-address";

    const labelSpan = document.createElement("span");
    labelSpan.style.fontWeight = "bold";
    labelSpan.textContent = "Адрес доставки: ";

    const valueSpan = document.createElement("span");
    valueSpan.textContent = order.delivery_address; // textContent защищает от XSS

    addressP.appendChild(labelSpan);
    addressP.appendChild(valueSpan);
    cardDiv.appendChild(headerDiv);
    cardDiv.appendChild(addressP);
  } else {
    cardDiv.appendChild(headerDiv);
  }

  // Список товаров (используем innerHTML, так как itemsHtml генерируется нами безопасно)
  const itemsUl = document.createElement("ul");
  itemsUl.className = "order-items";
  itemsUl.innerHTML = itemsHtml;
  cardDiv.appendChild(itemsUl);

  // Итого
  const totalDiv = document.createElement("div");
  totalDiv.className = "order-total";
  totalDiv.innerHTML = `Итого: <span>${order.total.toLocaleString("ru-RU")} ₽</span>`;
  cardDiv.appendChild(totalDiv);

  // Футер (кнопка/текст)
  const footerDiv = document.createElement("div");
  footerDiv.className = "order-footer";
  footerDiv.innerHTML = footer;
  cardDiv.appendChild(footerDiv);

  return cardDiv;
}

// Обработчик кнопки отмены заказа
function bindCancel(card, order, formattedDate, itemsHtml) {
  const btn = card.querySelector(".btn-cancel-order");
  if (!btn) return;

  btn.addEventListener("click", async () => {
    if (!window.confirm(`Отменить заказ №${order.order_id}?`)) return;
    btn.disabled = true;

    try {
      const response = await fetch(
        `${API_URL}/api/orders/${encodeURIComponent(order.order_id)}/cancel`,
        { method: "POST", credentials: "include" },
      );

      if (handleUnauthorizedResponse(response)) return;

      let data = null;
      try {
        data = await response.json();
      } catch (_) {}

      if (!response.ok) {
        showToast(
          data && typeof data.detail === "string"
            ? data.detail
            : "Не удалось отменить заказ",
          true,
        );
        btn.disabled = false;
        return;
      }

      order.status = "cancelled";
      // Перерисовываем карточку с новым статусом
      const newCard = renderOrderCard(order, formattedDate, itemsHtml);
      card.replaceWith(newCard);
      showToast(data && data.message ? data.message : "Заказ отменён", false);
    } catch (_) {
      showToast("Сервер недоступен. Попробуйте позже.", true);
      btn.disabled = false;
    }
  });
}

document.addEventListener("DOMContentLoaded", function () {
  const container = document.getElementById("orders-container");

  fetch(`${API_URL}/api/my-orders`, { credentials: "include" })
    .then((response) => {
      if (handleUnauthorizedResponse(response)) return null;
      if (!response.ok) throw new Error("Не удалось загрузить заказы");
      return response.json();
    })
    .then((orders) => {
      if (!orders) return;
      container.innerHTML = "";

      if (orders.length === 0) {
        container.innerHTML = `
          <div class="empty-orders">
            <span class="empty-icon empty-orders-ic"></span>
            <h2>У вас пока нет заказов</h2>
            <p style="color: var(--text-muted); margin-bottom: 2rem;">
              Самое время собрать свой идеальный ПК!
            </p>
            <a href="/catalog.html" class="button">Перейти в каталог</a>
          </div>
        `;
        return;
      }

      orders.forEach((order) => {
        const dateObj = new Date(order.created_at + "Z");
        const formattedDate = dateObj.toLocaleString("ru-RU", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        });

        // Генерируем HTML списка товаров (безопасно, т.к. данные из нашего API)
        const itemsHtml = order.items
          .map(
            (item) => `
            <li class="order-item">
              <a href="/product.html?id=${Number(item.product_id)}" class="order-item-name">
                ${escapeHtml(item.name)}
              </a>
              <span class="order-item-qty">${item.quantity} шт.</span>
              <span class="order-item-price">${item.total.toLocaleString("ru-RU")} ₽</span>
            </li>
          `,
          )
          .join("");

        const card = renderOrderCard(order, formattedDate, itemsHtml);
        bindCancel(card, order, formattedDate, itemsHtml);
        container.appendChild(card);
      });
    })
    .catch((error) => {
      console.error("Ошибка:", error);
      container.innerHTML = `
        <div class="empty-orders" style="border-color: var(--danger);">
          <span class="empty-icon empty-alert"></span>
          <h2 style="color: var(--danger);">Ошибка загрузки</h2>
          <p>Не удалось получить историю заказов. Попробуйте позже.</p>
        </div>
      `;
    });
});
