// Cầu nối giữa app (script thường trong index.html) và zmp-sdk của Zalo.
import { getAccessToken, openShareSheet, openWebview } from "zmp-sdk/apis";
import appConfig from "../app-config.json";

window.APP_CONFIG ||= appConfig;
window.zmpApi = { getAccessToken, openShareSheet, openWebview };
// Link ngoài (YouTube, Google) mở trong trình duyệt của Zalo
window.open = (url) => {
  openWebview({ url: String(url), config: { style: "normal" } }).catch(() => {});
  return null;
};
