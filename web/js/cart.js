const API_URL =
  location.protocol === "file:" ||
  (["localhost", "127.0.0.1"].includes(location.hostname) &&
    location.port !== "8000")
    ? "http://localhost:8000"
    : "";
document.addEventListener("DOMContentLoaded", function () {
  let cart = loadCart();
  const cartItemsContainer = document.getElementById("cart-items");
  const cartTotalElement = document.getElementById("cart-total");
  const cartCountElement = document.getElementById("cart-count");
  const btnCheckout = document.getElementById("btn-checkout");
  const checkoutResult = document.getElementById("checkout-result");
  const addressInput = document.getElementById("delivery-address");
  const MSG_KEY = "checkout_message";
  const MSG_DURATION = 3000;
  function setResult(text, className) {
    if (!checkoutResult) return;
    checkoutResult.textContent = "";
    if (!text) return;
    const span = document.createElement("span");
    span.className = className;
    span.textContent = text;
    checkoutResult.appendChild(span);
  }
  function closeCheckoutMessage() {
    localStorage.removeItem(MSG_KEY);
    setResult("");
  }
  function renderCheckoutMessage() {
    if (!checkoutResult) return;
    let data = null;
    try {
      data = JSON.parse(localStorage.getItem(MSG_KEY) || "null");
    } catch (e) {}
    if (!data) return;
    if (Date.now() >= data.until) {
      closeCheckoutMessage();
      return;
    }
    setResult(String(data.text), "checkout-success");
  }
  function showCheckoutMessage(text) {
    localStorage.setItem(
      MSG_KEY,
      JSON.stringify({ text: text, until: Date.now() + MSG_DURATION }),
    );
    renderCheckoutMessage();
  }
  setInterval(renderCheckoutMessage, 500);
  const warningsBox = document.getElementById("compat-warnings");
  let warnings = [];
  let checkSeq = 0;
  let checkTimer = null;
  function renderWarnings() {
    if (!warningsBox) return;
    warningsBox.textContent = "";
    warningsBox.hidden = warnings.length === 0;
    if (warnings.length === 0) return;
    const title = document.createElement("strong");
    title.textContent = "Проверка совместимости";
    const list = document.createElement("ul");
    warnings.forEach((text) => {
      const li = document.createElement("li");
      li.textContent = text;
      list.appendChild(li);
    });
    const note = document.createElement("p");
    note.textContent =
      "Заказ всё равно можно оформить, но сборка может не заработать.";
    warningsBox.append(title, list, note);
  }
  async function checkBuild() {
    const seq = ++checkSeq;
    const items = loadCart().map((i) => ({
      product_id: i.id,
      quantity: i.quantity,
    }));
    if (items.length < 2) {
      warnings = [];
      renderWarnings();
      return;
    }
    try {
      const response = await fetch(`${API_URL}/api/check-build`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
      if (!response.ok || seq !== checkSeq) return;
      const data = await response.json();
      warnings = Array.isArray(data.warnings) ? data.warnings : [];
    } catch (_) {
      warnings = [];
    }
    renderWarnings();
  }
  function scheduleCheck() {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(checkBuild, 250);
  }
  function saveAndRender() {
    saveCart(cart);
    renderCart();
    if (typeof updateCartBadge === "function") {
      updateCartBadge();
    }
  }
  function renderCart() {
    cart = loadCart();
    scheduleCheck();
    if (!cartItemsContainer) return;
    if (cart.length === 0) {
      cartItemsContainer.innerHTML = `
<div class="cart-placeholder" style="text-align: center; padding: 3rem 1rem;">
<span class="empty-icon empty-cart"></span>
<h2>Корзина пуста</h2>
<p style="color: var(--text-muted); margin: 1rem 0 2rem;">Добавьте товары из каталога</p>
<a href="/catalog.html" class="button">Перейти в каталог</a>
</div>
`;
      if (cartTotalElement) cartTotalElement.textContent = "0 ₽";
      if (cartCountElement) cartCountElement.textContent = "0";
      if (btnCheckout) btnCheckout.disabled = true;
      return;
    }
    if (btnCheckout) btnCheckout.disabled = false;
    let total = 0;
    let totalItems = 0;
    const html = cart
      .map((item) => {
        const itemTotal = item.price * item.quantity;
        total += itemTotal;
        totalItems += item.quantity;
        const meta = [item.brand, item.category].filter(Boolean).join(" · ");
        return `
<div class="cart-item" data-id="${item.id}">
<img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.name)}">
<div class="cart-item-info">
<h3><a href="/product.html?id=${item.id}">${escapeHtml(item.name)}</a></h3>
${meta ? `<p class="cart-item-meta">${escapeHtml(meta)}</p>` : ""}
</div>
<div class="qty-wrapper">
<button class="qty-btn btn-decrease" data-id="${item.id}" aria-label="Уменьшить">−</button>
<input type="number" class="qty-input" value="${item.quantity}" min="1" max="${MAX_QTY}" data-id="${item.id}">
<button class="qty-btn btn-increase" data-id="${item.id}" aria-label="Увеличить" ${item.quantity >= MAX_QTY ? "disabled" : ""}>+</button>
</div>
<div class="cart-item-price">${itemTotal.toLocaleString("ru-RU")} ₽</div>
<button class="btn-delete" data-id="${item.id}" title="Удалить" aria-label="Удалить">✕</button>
</div>
`;
      })
      .join("");
    cartItemsContainer.innerHTML = html;
    if (cartTotalElement)
      cartTotalElement.textContent = total.toLocaleString("ru-RU") + " ₽";
    if (cartCountElement) cartCountElement.textContent = totalItems;
  }
  if (cartItemsContainer) {
    cartItemsContainer.addEventListener("click", function (e) {
      const target = e.target;
      const id = parseInt(target.dataset.id, 10);
      if (!id) return;
      cart = loadCart();
      const itemIndex = cart.findIndex((i) => i.id === id);
      if (itemIndex === -1) return;
      if (target.classList.contains("btn-decrease")) {
        if (cart[itemIndex].quantity > 1) {
          cart[itemIndex].quantity--;
        } else {
          cart.splice(itemIndex, 1);
        }
        saveAndRender();
      } else if (target.classList.contains("btn-increase")) {
        if (cart[itemIndex].quantity < MAX_QTY) {
          cart[itemIndex].quantity++;
        }
        saveAndRender();
      } else if (target.classList.contains("btn-delete")) {
        cart.splice(itemIndex, 1);
        saveAndRender();
      }
    });
    cartItemsContainer.addEventListener("change", function (e) {
      if (!e.target.classList.contains("qty-input")) return;
      const id = parseInt(e.target.dataset.id, 10);
      cart = loadCart();
      const itemIndex = cart.findIndex((i) => i.id === id);
      if (itemIndex === -1) return;
      let val = parseInt(e.target.value, 10);
      if (isNaN(val)) val = cart[itemIndex].quantity;
      if (val < 1) val = 1;
      if (val > MAX_QTY) val = MAX_QTY;
      cart[itemIndex].quantity = val;
      saveAndRender();
    });
  }
  if (btnCheckout) {
    btnCheckout.addEventListener("click", async function (e) {
      e.preventDefault();
      cart = loadCart();
      if (cart.length === 0) {
        setResult("Корзина пуста", "checkout-error");
        return;
      }
      if (!localStorage.getItem("username")) {
        clearSessionState(true);
        return;
      }
      const address = addressInput
        ? addressInput.value.split(/\s+/).filter(Boolean).join(" ")
        : "";
      if (address.length < 10) {
        setResult(
          "Укажите адрес доставки: город, улица, дом",
          "checkout-error",
        );
        if (addressInput) addressInput.focus();
        return;
      }
      // ИЗМЕНЕНИЕ: ждём ответа модального окна через await
      if (warnings.length > 0) {
        const warningHtml = warnings
          .map((w) => `<li>${escapeHtml(w)}</li>`)
          .join("");
        const ok = await showConfirmModal(
          "Найдены проблемы совместимости",
          `<ul style="text-align:left;margin-bottom:1rem;padding-left:1.2rem;color:var(--text);">${warningHtml}</ul>Заказ всё равно можно оформить, но сборка может не заработать. Оформить?`,
        );
        if (!ok) return; // нажали "Отмена" — выходим
      }
      setResult("Оформляем заказ…", "checkout-loading");
      btnCheckout.disabled = true;
      try {
        const syncStatus = await pushCart(cart);
        if (syncStatus === 401) {
          clearSessionState(true);
          return;
        }
        if (syncStatus !== 200) {
          throw new Error(
            syncStatus === 0
              ? "Сервер недоступен. Попробуйте позже."
              : "Не удалось сохранить корзину на сервере. Обновите страницу и попробуйте ещё раз.",
          );
        }
        async function sendOrder() {
          return fetch(`${API_URL}/api/orders`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({
              delivery_address: address,
              accept_warnings: true,
            }),
          });
        }
        let response = await sendOrder();
        if (handleUnauthorizedResponse(response)) {
          return;
        }
        let result = null;
        try {
          result = await response.json();
        } catch (_) {}
        // Сервер нашёл проблемы, которых страница не показала: спрашиваем и пробуем ещё раз
        if (
          response.status === 409 &&
          result &&
          result.detail &&
          result.detail.code === "compat_warnings"
        ) {
          warnings = result.detail.warnings || [];
          renderWarnings();
          const warningHtml = warnings
            .map((w) => `<li>${escapeHtml(w)}</li>`)
            .join("");
          const ok = await showConfirmModal(
            "Сервер обнаружил несовместимость",
            `<ul style="text-align:left;margin-bottom:1rem;padding-left:1.2rem;color:var(--text);">${warningHtml}</ul>Всё равно оформить?`,
          );
          if (!ok) {
            setResult("");
            btnCheckout.disabled = false;
            return;
          }
          response = await sendOrder();
          if (handleUnauthorizedResponse(response)) {
            return;
          }
          result = null;
          try {
            result = await response.json();
          } catch (_) {}
        }
        if (!response.ok) {
          throw new Error(
            result && typeof result.detail === "string"
              ? result.detail
              : "Не удалось оформить заказ. Проверьте корзину и попробуйте ещё раз.",
          );
        }
        const totalText = cartTotalElement ? cartTotalElement.textContent : "";
        showCheckoutMessage(
          `Заказ №${result.order_id} на сумму ${totalText} оформлен!`,
        );
        cart = [];
        localStorage.setItem("cart", "[]");
        if (addressInput) addressInput.value = "";
        renderCart();
        if (typeof updateCartBadge === "function") updateCartBadge();
      } catch (error) {
        const offline = error instanceof TypeError;
        setResult(
          offline ? "Сервер недоступен. Попробуйте позже." : error.message,
          "checkout-error",
        );
        btnCheckout.disabled = false;
      }
    });
  }
  window.addEventListener("cart-synced", renderCart);
  renderCart();
  renderCheckoutMessage();
});
