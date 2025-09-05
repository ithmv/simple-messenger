# Simple Messenger (Node.js + Socket.IO)

Мини‑мессенджер с регистрацией/логином (JWT в httpOnly cookie), SQLite‑хранилищем и realtime‑чатом через Socket.IO.



[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy)

## Возможности
- Регистрация/логин с bcrypt‑хешированием
- Комнаты (**room**) и личные сообщения (**DM**)
- История сообщений по комнате (SQLite)
- Онлайн‑список участников комнаты (реальное время)

## Быстрый старт (локально)
```bash
npm install
npm start
# открой http://localhost:3000
```
По умолчанию используется `JWT_SECRET=dev_secret_change_me`. Для продакшена задай переменную окружения `JWT_SECRET`.

## Структура
```
server.js
public/
  index.html
  app.js
  styles.css
```

## Деплой на Render (быстро)
1. Создай новый GitHub‑репозиторий и запушь этот код.
2. В Render: **New → Web Service** → подключи репозиторий.
3. Build/Start: Render возьмёт из `package.json` (`npm start`).
4. В **Environment** добавь переменную `JWT_SECRET`.
5. Нажми **Deploy** → получишь URL вида `https://<app>.onrender.com`.

> Замечание: на бесплатных тарифах файловая система эфемерная — файл `data.db` может сбрасываться при перезапусках. Для постоянной истории лучше вынести БД (например, Render Postgres).
