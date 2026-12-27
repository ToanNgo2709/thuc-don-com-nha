-- Cơ sở dữ liệu D1 của Cơm nhà. Chạy: npx wrangler d1 execute comnha --remote --file schema.sql
CREATE TABLE IF NOT EXISTS families (code TEXT PRIMARY KEY, data TEXT NOT NULL, ver INTEGER NOT NULL DEFAULT 1, updated INTEGER);
CREATE TABLE IF NOT EXISTS users (sub TEXT PRIMARY KEY, code TEXT NOT NULL, email TEXT, name TEXT, at INTEGER);
CREATE INDEX IF NOT EXISTS users_code ON users (code);
CREATE TABLE IF NOT EXISTS recipes (k TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS quota (k TEXT PRIMARY KEY, n INTEGER NOT NULL);
