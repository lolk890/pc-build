// PC Build — общие функции для всех страниц
const COMMON_API_URL =
  location.protocol === "file:" ||
  (["localhost", "127.0.0.1"].includes(location.hostname) &&
    location.port !== "8000")
    ? "http://localhost:8000"
    : "";
const MAX_QTY = 99;
const POPULAR_IDS = [1, 2, 3, 4, 5, 6, 9, 12];
function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
function loadCart() {
  let raw;
  try {
    raw = JSON.parse(localStorage.getItem("cart") || "[]");
  } catch (_) {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item) =>
        item &&
        Number.isInteger(item.id) &&
        typeof item.name === "string" &&
        Number.isFinite(item.price) &&
        item.price >= 0,
    )
    .map((item) => ({
      id: item.id,
      name: item.name,
      price: item.price,
      brand: typeof item.brand === "string" ? item.brand : "",
      category: typeof item.category === "string" ? item.category : "",
      image: typeof item.image === "string" ? item.image : "",
      quantity: Math.min(
        MAX_QTY,
        Math.max(1, parseInt(item.quantity, 10) || 1),
      ),
    }));
}
let cartLocalVersion = 0;
let cartPushChain = Promise.resolve();
function isLoggedIn() {
  return Boolean(localStorage.getItem("username"));
}
function saveCart(cart) {
  localStorage.setItem("cart", JSON.stringify(cart));
  cartLocalVersion++;
  pushCart(cart);
}
function pushCart(cart) {
  if (!isLoggedIn()) return Promise.resolve(0);
  const body = JSON.stringify({
    items: cart.map((item) => ({
      product_id: item.id,
      quantity: item.quantity,
    })),
  });
  const request = cartPushChain.then(() =>
    fetch(`${COMMON_API_URL}/api/cart`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      keepalive: true,
      body,
    }).then(
      (response) => response.status,
      () => 0,
    ),
  );
  cartPushChain = request.then(() => {});
  return request;
}
function applyServerCart(items) {
  localStorage.setItem("cart", JSON.stringify(items));
  updateCartBadge();
  window.dispatchEvent(new Event("cart-synced"));
}
async function pullCart() {
  if (!isLoggedIn()) return;
  await cartPushChain;
  const versionBefore = cartLocalVersion;
  try {
    const response = await fetch(`${COMMON_API_URL}/api/cart`, {
      credentials: "include",
    });
    if (!response.ok || versionBefore !== cartLocalVersion) return;
    const data = await response.json();
    applyServerCart(data.items);
  } catch (_) {}
}
async function mergeCartAfterLogin() {
  try {
    const response = await fetch(`${COMMON_API_URL}/api/cart/merge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        items: loadCart().map((item) => ({
          product_id: item.id,
          quantity: item.quantity,
        })),
      }),
    });
    if (response.ok) {
      const data = await response.json();
      localStorage.setItem("cart", JSON.stringify(data.items));
    }
  } catch (_) {}
}
function showToast(message, isError) {
  const old = document.querySelector(".toast-notification");
  if (old) old.remove();
  const toast = document.createElement("div");
  toast.className =
    "toast-notification " + (isError ? "toast-error" : "toast-success");
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => {
    toast.classList.add("toast-hide");
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}
const MAX_COMPARE = 4;
const NEXT_PAGES = [
  "/cart.html",
  "/orders.html",
  "/catalog.html",
  "/compare.html",
];
function loginUrl() {
  const path = window.location.pathname;
  return NEXT_PAGES.includes(path)
    ? "/login.html?next=" + encodeURIComponent(path)
    : "/login.html";
}
function clearSessionState(redirectToLogin = false) {
  localStorage.removeItem("user_id");
  localStorage.removeItem("username");
  if (redirectToLogin && window.location.pathname !== "/login.html") {
    window.location.href = loginUrl();
  }
}
function handleUnauthorizedResponse(response) {
  if (response && response.status === 401) {
    clearSessionState(true);
    return true;
  }
  return false;
}
function updateCartBadge() {
  const cart = loadCart();
  const totalItems = cart.reduce((sum, item) => sum + item.quantity, 0);
  const cartLink = document.querySelector(
    'a[href="cart.html"], a[href="/cart.html"]',
  );
  if (!cartLink) return;
  const oldBadge = cartLink.querySelector(".cart-badge");
  if (oldBadge) oldBadge.remove();
  if (totalItems > 0) {
    const badge = document.createElement("span");
    badge.className = "cart-badge pop";
    badge.textContent = totalItems > 99 ? "99+" : totalItems;
    cartLink.appendChild(badge);
  }
}
function updateCompareBadge() {
  const compareList = JSON.parse(localStorage.getItem("compare") || "[]");
  const compareLink = document.querySelector(
    'a[href="compare.html"], a[href="/compare.html"]',
  );
  if (!compareLink) return;
  const oldBadge = compareLink.querySelector(".compare-badge");
  if (oldBadge) oldBadge.remove();
  if (compareList.length > 0) {
    const badge = document.createElement("span");
    badge.className = "compare-badge";
    badge.textContent = compareList.length > 9 ? "9+" : compareList.length;
    compareLink.appendChild(badge);
  }
}
function updateAuthUI() {
  const username = localStorage.getItem("username");
  const header = document.querySelector(".site-header");
  if (!header) return;
  let loginLink = header.querySelector(".btn-login");
  const userMenu = header.querySelector(".user-menu");
  const userIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: middle; margin-right: 6px;"><circle cx="12" cy="8" r="4"></circle><path d="M4 21a8 8 0 0 1 16 0"></path></svg>`;
  const arrowSvg = `<svg class="user-arrow" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-left: 6px; vertical-align: middle;"><polyline points="6 9 12 15 18 9"></polyline></svg>`;
  const displayName =
    username && username.length > 6
      ? username.substring(0, 6) + "..."
      : username;
  function fillUserName(el) {
    el.innerHTML =
      userIconSvg + '<span class="user-name-text"></span>' + arrowSvg;
    el.querySelector(".user-name-text").textContent = displayName;
  }
  if (username) {
    if (loginLink) loginLink.remove();
    if (userMenu) {
      const nameSpan = userMenu.querySelector(".user-name");
      if (nameSpan) fillUserName(nameSpan);
      return;
    }
    const menu = document.createElement("div");
    menu.className = "user-menu";
    const nameEl = document.createElement("span");
    nameEl.className = "user-name";
    fillUserName(nameEl);
    const dropdown = document.createElement("div");
    dropdown.className = "user-dropdown";
    dropdown.innerHTML = `
<a href="orders.html" class="dropdown-item">Мои заказы</a>
<a href="#" class="dropdown-item dropdown-logout">Выйти</a>
`;
    menu.appendChild(nameEl);
    menu.appendChild(dropdown);
    header.appendChild(menu);
    nameEl.addEventListener("click", function (e) {
      e.stopPropagation();
      const isOpen = menu.classList.contains("open");
      menu.classList.toggle("open", !isOpen);
      dropdown.classList.toggle("active", !isOpen);
    });
    document.addEventListener("click", function () {
      menu.classList.remove("open");
      dropdown.classList.remove("active");
    });
    dropdown.addEventListener("click", function (e) {
      e.stopPropagation();
    });
    const logoutBtn = dropdown.querySelector(".dropdown-logout");
    logoutBtn.addEventListener("click", async function (e) {
      e.preventDefault();
      try {
        await fetch(`${COMMON_API_URL}/api/logout`, {
          method: "POST",
          credentials: "include",
        });
      } catch (_) {}
      localStorage.removeItem("cart");
      localStorage.removeItem("checkout_message");
      clearSessionState(false);
      window.location.reload();
    });
  } else {
    if (userMenu) userMenu.remove();
    if (!loginLink) {
      loginLink = document.createElement("a");
      loginLink.className = "btn-login";
      loginLink.textContent = "Войти";
      header.appendChild(loginLink);
    }
    loginLink.setAttribute("href", "/login.html");
  }
}
async function syncSession() {
  if (!localStorage.getItem("username")) return false;
  try {
    const response = await fetch(`${COMMON_API_URL}/api/me`, {
      credentials: "include",
    });
    if (response.status === 401) {
      clearSessionState(false);
      updateAuthUI();
      return false;
    }
    return response.ok;
  } catch (_) {
    return false;
  }
}

// ====== МОДАЛЬНОЕ ОКНО ПОДТВЕРЖДЕНИЯ ======
// Возвращает Promise: true — если нажали "Подтвердить", false — если "Отмена" или закрыли
function showConfirmModal(title, message) {
  return new Promise((resolve) => {
    let overlay = document.getElementById("confirm-overlay");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "confirm-overlay";
      overlay.className = "confirm-overlay";
      overlay.innerHTML = `
<div class="confirm-modal">
<div class="confirm-icon"></div>
<h3 id="confirm-title"></h3>
<p id="confirm-message"></p>
<div class="confirm-buttons">
<button class="btn-confirm-no" id="btn-confirm-no">Отмена</button>
<button class="btn-confirm-yes" id="btn-confirm-yes">Подтвердить</button>
</div>
</div>
`;
      document.body.appendChild(overlay);
    }
    const titleEl = document.getElementById("confirm-title");
    const msgEl = document.getElementById("confirm-message");
    const btnYes = document.getElementById("btn-confirm-yes");
    const btnNo = document.getElementById("btn-confirm-no");
    titleEl.textContent = title;
    msgEl.innerHTML = message;
    overlay.classList.add("active");
    // Удаляем старые обработчики через cloneNode, чтобы не дублировались
    const newBtnYes = btnYes.cloneNode(true);
    const newBtnNo = btnNo.cloneNode(true);
    btnYes.parentNode.replaceChild(newBtnYes, btnYes);
    btnNo.parentNode.replaceChild(newBtnNo, btnNo);
    const close = (result) => {
      overlay.classList.remove("active");
      resolve(result);
    };
    document.getElementById("btn-confirm-yes").onclick = () => close(true);
    document.getElementById("btn-confirm-no").onclick = () => close(false);
    overlay.onclick = (e) => {
      if (e.target === overlay) close(false);
    };
  });
}

document.addEventListener("DOMContentLoaded", function () {
  updateCartBadge();
  updateCompareBadge();
  updateAuthUI();
  syncSession().then((ok) => {
    if (ok) pullCart();
  });
});
