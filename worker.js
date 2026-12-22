/**
 * Cloudflare Worker: принимает заявку с сайта и отправляет её в Telegram.
 * Токен бота хранится ТОЛЬКО в секретах функции и никогда не попадает на страницу.
 *
 * ===== Как запустить =====
 * 1. Создай бота: напиши @BotFather, команда /newbot, сохрани токен.
 * 2. Узнай свой chat_id: напиши своему боту любое сообщение, затем открой в браузере
 *      https://api.telegram.org/bot<ТВОЙ_ТОКЕН>/getUpdates
 *    и найди в ответе "chat":{"id": ...}. Это число и есть chat_id.
 *    (Не вставляй токен в чужие сайты и в публичный код.)
 * 3. Установи Wrangler и войди в аккаунт Cloudflare:
 *      npm install -g wrangler
 *      wrangler login
 * 4. Положи секреты (значения вводятся в терминале и нигде не сохраняются в файлах):
 *      wrangler secret put BOT_TOKEN
 *      wrangler secret put CHAT_ID
 *    Необязательно:
 *      wrangler secret put ALLOWED_ORIGIN       (адрес твоего сайта, например https://mysite.ru)
 *      wrangler secret put TURNSTILE_SECRET     (секретный ключ капчи Turnstile)
 * 5. Задеплой:
 *      wrangler deploy
 *    Wrangler покажет адрес функции. Вставь его в WORKER_URL в telegram-form.html.
 */

const MAX_BODY = 4000;

function cors(env, request) {
  const origin = request.headers.get("Origin") || "";
  const allowed = env.ALLOWED_ORIGIN;
  // Если ALLOWED_ORIGIN задан, пускаем только его. Иначе пускаем всех (удобно для проб).
  const allow = allowed ? (origin === allowed ? origin : allowed) : "*";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"
  };
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers }
  });
}

const clean = (v, max) =>
  String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);

async function checkTurnstile(token, secret, ip) {
  const body = new FormData();
  body.append("secret", secret);
  body.append("response", token || "");
  if (ip) body.append("remoteip", ip);
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
  const out = await r.json().catch(() => ({}));
  return !!out.success;
}

export default {
  async fetch(request, env) {
    const headers = cors(env, request);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (request.method !== "POST") return json({ ok: false, error: "Только POST" }, 405, headers);

    if (!env.BOT_TOKEN || !env.CHAT_ID) {
      return json({ ok: false, error: "Функция не настроена" }, 500, headers);
    }

    const raw = await request.text();
    if (raw.length > MAX_BODY) return json({ ok: false, error: "Слишком длинное сообщение" }, 413, headers);

    let data;
    try { data = JSON.parse(raw); } catch { return json({ ok: false, error: "Неверный формат" }, 400, headers); }

    // Ловушка: человек это поле не видит. Если оно заполнено, это бот.
    // Отвечаем «успехом», чтобы бот не понял, что его раскрыли, но ничего не отправляем.
    if (clean(data.website, 200)) return json({ ok: true }, 200, headers);

    // Капча (если включена секретом TURNSTILE_SECRET)
    if (env.TURNSTILE_SECRET) {
      const ip = request.headers.get("CF-Connecting-IP");
      const ok = await checkTurnstile(data["cf-turnstile-response"], env.TURNSTILE_SECRET, ip);
      if (!ok) return json({ ok: false, error: "Не пройдена проверка на робота" }, 403, headers);
    }

    const name = clean(data.name, 80);
    const contact = clean(data.contact, 80);
    const message = clean(data.message, 1000);
    if (!name || !contact) return json({ ok: false, error: "Заполните имя и контакт" }, 400, headers);

    // Обычный текст без parse_mode: пользовательский ввод не может сломать разметку.
    const text =
      "Новая заявка с сайта\n\n" +
      "Имя: " + name + "\n" +
      "Контакт: " + contact + "\n" +
      (message ? "Сообщение: " + message : "");

    const tg = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: env.CHAT_ID, text })
    });

    if (!tg.ok) return json({ ok: false, error: "Telegram не принял заявку" }, 502, headers);
    return json({ ok: true }, 200, headers);
  }
};
