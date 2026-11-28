const DATABASE_NAME = "lcb-assistant-operator-assets";
const STORE_NAME = "animations";
const DATABASE_VERSION = 1;

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME, { keyPath: "key" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("无法打开角色素材本地存储。"));
  });
}

export async function listOperatorAnimations() {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error("读取本地角色素材失败。"));
    });
  } finally { database.close(); }
}

export async function saveOperatorAnimations(records) {
  if (!Array.isArray(records) || !records.length) return;
  const database = await openDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      for (const record of records) store.put(record);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error("保存角色动画失败。"));
      transaction.onabort = () => reject(transaction.error || new Error("保存角色动画时事务已取消。"));
    });
  } finally { database.close(); }
}
