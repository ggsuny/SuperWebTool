import { getLocalDirectory, setLocalDirectory } from "./local-notes.mjs";

const status = document.querySelector("#directoryStatus");
const choose = document.querySelector("#chooseDirectory");
const reset = document.querySelector("#resetDirectory");

async function showDirectory() {
  try {
    const directory = await getLocalDirectory();
    const { saveDir = "page-notes" } = await chrome.storage.sync.get({ saveDir: "page-notes" });
    status.textContent = directory ? `本地文件夹：${directory.name}` : `本地文件夹：浏览器下载目录 / ${saveDir}`;
  } catch (error) {
    status.textContent = `读取保存位置失败：${error.message}`;
  }
}

choose.addEventListener("click", async () => {
  try {
    // The picker needs a direct user gesture in a visible extension page.
    const directory = await window.showDirectoryPicker({ id: "pit-notes", mode: "readwrite" });
    choose.disabled = reset.disabled = true;
    await setLocalDirectory(directory);
    await showDirectory();
  } catch (error) {
    if (error.name !== "AbortError") status.textContent = `无法设置文件夹：${error.message}`;
  } finally {
    choose.disabled = reset.disabled = false;
  }
});

reset.addEventListener("click", async () => {
  choose.disabled = reset.disabled = true;
  try {
    await setLocalDirectory(null);
    await chrome.storage.sync.set({ saveDir: "page-notes" });
    await showDirectory();
  } catch (error) {
    status.textContent = `无法设置下载目录：${error.message}`;
  } finally {
    choose.disabled = reset.disabled = false;
  }
});

showDirectory();
