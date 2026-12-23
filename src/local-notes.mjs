const DATABASE = "pit-local-notes";
let saveQueue = Promise.resolve();

// Directory handles stay on this device and are never synced to another browser.
export async function getLocalDirectory() {
  return directoryTransaction("readonly", store => store.get("directory"));
}

export async function setLocalDirectory(directory) {
  return directoryTransaction("readwrite", store => directory ? store.put(directory, "directory") : store.delete("directory"));
}

async function directoryTransaction(mode, operation) {
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("settings");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction("settings", mode);
      const request = operation(transaction.objectStore("settings"));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error || request.error);
      transaction.onabort = () => reject(transaction.error || new Error("本地文件夹设置未保存。"));
    });
  } finally {
    database.close();
  }
}

export function saveLocalMarkdown(filename, markdown, saveDir = "page-notes") {
  const task = saveQueue.then(async () => {
    const directory = await getLocalDirectory();
    if (directory) return writeToDirectory(directory, filename, markdown);
    return downloadMarkdown(filename, markdown, saveDir);
  });
  saveQueue = task.catch(() => {});
  return task;
}

export async function writeToDirectory(directory, filename, markdown) {
  if (!filename?.endsWith(".md") || /[\\/\x00-\x1f]/.test(filename)) throw new Error("无效的本地笔记文件名。");
  if (await directory.queryPermission({ mode: "readwrite" }) !== "granted") {
    throw new Error("本地文件夹授权已失效，请在设置中打开「本地保存位置」重新授权。");
  }
  let name = filename;
  for (let suffix = 1; ; suffix++) {
    try {
      await directory.getFileHandle(name);
      name = `${filename.slice(0, -3)} (${suffix}).md`;
    } catch (error) {
      if (error.name !== "NotFoundError") throw error;
      break;
    }
  }
  const handle = await directory.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(markdown);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
  return { filename: name, directory: directory.name };
}

export async function downloadMarkdown(filename, markdown, saveDir) {
  const directory = String(saveDir || "page-notes").replace(/\\/g, "/").trim();
  if (directory.startsWith("/") || directory.split("/").some(part => !part || part === "." || part === "..")
    || /[:\x00-\x1f]/.test(directory)) {
    throw new Error("下载子目录无效，请在「本地保存位置」选择文件夹。");
  }
  const id = await chrome.downloads.download({
    url: `data:text/markdown;charset=utf-8,${encodeURIComponent(markdown)}`,
    filename: `${directory}/${filename}`, conflictAction: "uniquify", saveAs: false
  });
  // Subscribe before inspecting the current state so quick downloads cannot be missed.
  await new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(onChanged);
      error ? reject(error) : resolve();
    };
    const onChanged = delta => {
      if (delta.id !== id) return;
      if (delta.state?.current === "complete") finish();
      if (delta.state?.current === "interrupted") finish(new Error("本地下载中断，请检查浏览器下载记录。"));
    };
    const timer = setTimeout(() => finish(new Error("本地下载尚未完成，请检查浏览器下载记录后重试。")), 20000);
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.search({ id }).then(([item]) => {
      if (item?.state === "complete") finish();
      if (!item || item.state === "interrupted") finish(new Error("本地下载失败，请检查浏览器下载记录。"));
    }, finish);
  });
  return { filename, downloadId: id, directory };
}
