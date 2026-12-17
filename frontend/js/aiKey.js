// 用户自备 DeepSeek Key 本机存储：只写入浏览器 localStorage，绝不上传保存到服务器/代码/日志/数据库
export const KEY_STORAGE = 'quant-genesis.deepseek.key';
export const MODEL_STORAGE = 'quant-genesis.deepseek.model';
export const KEY_PATTERN = /^sk-[A-Za-z0-9_-]{16,}$/;
export const DEEPSEEK_MODELS = [
  { key: 'deepseek-chat', label: 'V3 · 通用' },
  { key: 'deepseek-reasoner', label: 'R1 · 推理' },
];

function readStorage(key) {
  try { return window.localStorage.getItem(key) || ''; } catch (e) { return ''; }
}
function writeStorage(key, value) {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch (e) { /* 本机存储不可用时忽略 */ }
}

export function loadKey() {
  return readStorage(KEY_STORAGE).trim();
}
export function saveKey(key) {
  writeStorage(KEY_STORAGE, String(key || '').trim());
}
export function clearKey() {
  writeStorage(KEY_STORAGE, '');
}
export function keyValid(key) {
  return KEY_PATTERN.test(String(key || '').trim());
}
export function maskKey(key) {
  const k = String(key || '').trim();
  if (k.length <= 8) return k.slice(0, 2) + '…';
  return k.slice(0, 5) + '…' + k.slice(-4);
}
export function loadModel() {
  return readStorage(MODEL_STORAGE) === 'deepseek-reasoner' ? 'deepseek-reasoner' : 'deepseek-chat';
}
export function saveModel(model) {
  writeStorage(MODEL_STORAGE, model === 'deepseek-reasoner' ? 'deepseek-reasoner' : 'deepseek-chat');
}
export function getKeyHeader() {
  const k = loadKey();
  return k ? { 'X-DeepSeek-Key': k } : {};
}
export function getModelHeader() {
  return { 'X-DeepSeek-Model': loadModel() };
}
