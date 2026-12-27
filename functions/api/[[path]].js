// Cloudflare Pages Functions: mọi /api/* đi qua server/api.js
import { handle } from "../../server/api.js";

export const onRequest = ({ request, env }) => handle(request, env);
