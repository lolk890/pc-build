const API_URL =
  location.protocol === "file:" ||
  (["localhost", "127.0.0.1"].includes(location.hostname) &&
    location.port !== "8000")
    ? "http://localhost:8000"
    : "";
const STATUS_LABELS = { new: "Новый", cancelled: "Отменён" };
const SUPPORT_PHONE = "+7 (812) 123-45-67";
function renderOrderCard(order, formattedDate, itemsHtml) {
  const status = order.status === "cancelled" ? "cancelled" : "new";
  const footer =
    status === "cancelled"
      ? `<p class="order-refund">Заказ отменён. Чтобы вернуть деньги, позвоните в поддержку: <a href="tel:+78121234567">${SUPPORT_PHONE}</a>.</p>`
      : `<button type="button" class="button-reset btn-cancel-order">Отменить заказ</button>`;
  return `<div class="order-header"> <span class="order-id">Заказ №${Number(order.order_id)}</span> <span class="order-status order-status-${status}">${STATUS_LABELS[status]}</span> <span class="order-date">${formattedDate}</span> </div> ${order.delivery_address ? `<p class="order-address">Адрес доставки: ${escapeHtml(order.delivery_address)}</p>` : ""} <ul class="order-items"> ${itemsHtml} </ul> <div class="order-total"> Итого: <span>${order.total.toLocaleString("ru-RU")} ₽</span> </div> ${footer}`;
}
function bindCancel(card, order, formattedDate, itemsHtml) {
  const btn = card.querySelector(".btn-cancel-order");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    // ИЗМЕНЕНИЕ: ждём ответа модального окна через await
    const ok = await showConfirmModal(
      "Отмена заказа",
      `Вы действительно хотите отменить заказ №${order.order_id}? Это действие нельзя будет отменить.`,
    );
    if (!ok) return; // нажали "Отмена" — выходим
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
      card.innerHTML = renderOrderCard(order, formattedDate, itemsHtml);
      showToast(data && data.message ? data.message : "Заказ отменён", false);
    } catch (_) {
      showToast("Сервер недоступен. Попробуйте позже.", true);
      btn.disabled = false;
    }
  });
}
document.addEventListener("DOMContentLoaded", function () {
  const container = document.getElementById("orders-container");
  fetch(`${API_URL}/api/my-orders`, {
    credentials: "include",
  })
    .then((response) => {
      if (handleUnauthorizedResponse(response)) {
        return null;
      }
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
        const itemsHtml = order.items
          .map(
            (item) => `
<li class="order-item">
<a href="/product.html?id=${Number(item.product_id)}" class="order-item-name">${escapeHtml(item.name)}</a>
<span class="order-item-qty">${item.quantity} шт.</span>
<span class="order-item-price">${item.total.toLocaleString("ru-RU")} ₽</span>
</li>
`,
          )
          .join("");
        const card = document.createElement("div");
        card.className = "order-card fade-in";
        card.innerHTML = renderOrderCard(order, formattedDate, itemsHtml);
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
