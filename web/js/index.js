// PC Build — главная страница: подборка популярных товаров с сервера

const API_URL =
  location.protocol === "file:" ||
  (["localhost", "127.0.0.1"].includes(location.hostname) &&
    location.port !== "8000")
    ? "http://localhost:8000"
    : "";

async function renderPopularProducts() {
  const popularGrid = document.getElementById("popular-products");
  if (!popularGrid) return;

  popularGrid.innerHTML =
    '<li class="lead">Загрузка популярных комплектующих...</li>';

  try {
    const response = await fetch(`${API_URL}/api/products`);
    if (!response.ok) {
      throw new Error(`Ошибка сервера (${response.status})`);
    }

    const products = await response.json();
    if (!Array.isArray(products) || products.length === 0) {
      popularGrid.innerHTML = '<li class="lead">Товары не найдены</li>';
      return;
    }

    const selected = POPULAR_IDS
      .map((id) => products.find((p) => p.id === id))
      .filter(Boolean);

    const itemsToRender = selected.length > 0 ? selected : products.slice(0, 8);

    popularGrid.innerHTML = "";

    itemsToRender.forEach((product) => {
      const li = document.createElement("li");
      li.className = "card fade-in";
      li.innerHTML = `
        <a href="/product.html?id=${encodeURIComponent(product.id)}">
          <img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}" />
          <h3 class="card-title">${escapeHtml(product.name)}</h3>
          <p>${escapeHtml(product.shortDesc || product.category)}</p>
        </a>
      `;
      popularGrid.appendChild(li);
    });
  } catch (error) {
    console.error("Ошибка загрузки популярных товаров:", error);
    popularGrid.innerHTML =
      '<li class="lead">Не удалось загрузить товары с сервера. Проверьте запуск сервера (python main.py).</li>';
  }
}

document.addEventListener("DOMContentLoaded", renderPopularProducts);
