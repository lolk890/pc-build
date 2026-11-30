// PC Build — контакты: валидация + toast по центру экрана
document.addEventListener("DOMContentLoaded", function () {
  const form = document.getElementById("contact-form");
  if (!form) return;

  function showToast(message, isError) {
    const oldToast = document.querySelector(".toast-notification");
    if (oldToast) oldToast.remove();
    const toast = document.createElement("div");
    toast.className =
      "toast-notification " + (isError ? "toast-error" : "toast-success");
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => {
      toast.classList.add("toast-hide");
      setTimeout(() => {
        if (toast.parentNode) toast.remove();
      }, 300);
    }, 3000);
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();

    const name = document.getElementById("field-name");
    const email = document.getElementById("field-email");
    const message = document.getElementById("field-message");
    if (!name || !email || !message) {
      showToast("Ошибка формы", true);
      return;
    }

    let isValid = true;
    const errName = document.getElementById("error-name");
    const errEmail = document.getElementById("error-email");
    const errMessage = document.getElementById("error-message");

    if (name.value.trim().length < 2) {
      if (errName) errName.textContent = "Введите имя (минимум 2 символа)";
      name.classList.add("invalid");
      isValid = false;
    } else {
      if (errName) errName.textContent = "";
      name.classList.remove("invalid");
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    if (!emailRegex.test(email.value.trim())) {
      if (errEmail) errEmail.textContent = "Введите корректный email";
      email.classList.add("invalid");
      isValid = false;
    } else {
      if (errEmail) errEmail.textContent = "";
      email.classList.remove("invalid");
    }

    if (message.value.trim().length < 10) {
      if (errMessage) errMessage.textContent = "Минимум 10 символов";
      message.classList.add("invalid");
      isValid = false;
    } else {
      if (errMessage) errMessage.textContent = "";
      message.classList.remove("invalid");
    }

    if (!isValid) {
      showToast("Проверьте поля формы", true);
      return;
    }

    showToast("Сообщение отправлено!", false);
    form.reset();
  });
});
