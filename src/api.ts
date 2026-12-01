/* Tauri 后端命令封装 */
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { stripFileScheme, type PlatformInfo } from "./platform";
import type {
  FileContent,
  FileEntry,
  PluginPkgInfo,
  SmbCacheStatus,
  SmbFileEntry,
  SmbServer,
  StoreData,
} from "./types";

export const api = {
  openText: (path: string, encoding?: string) =>
    invoke<FileContent>("open_text_file", { path, encoding: encoding ?? null }),
  listZip: (path: string, natural: boolean) =>
    invoke<string[]>("open_zip_file", { path, natural }),
  readZip: (path: string, entryName: string, encoding?: string) =>
    invoke<FileContent>("read_zip_entry", { path, entryName, encoding: encoding ?? null }),
  saveText: (path: string, content: string, encoding: string) =>
    invoke<void>("save_text_file", { path, content, encoding }),
  editSave: (path: string, content: string, encoding: string) =>
    invoke<void>("edit_save", { path, content, encoding }),
  /** 移动端另存为（票 19）：导出书库 Exports/（「文件」App 可见），重名自动
     编号，返回存储路径令牌（库根相对，不透明）。iOS 系统保存面板不出现
     （spec S2），移动端不走 dialog save() */
  exportText: (name: string, content: string, encoding: string) =>
    invoke<string>("export_text_file", { name, content, encoding }),
  reorder: (content: string) => invoke<string>("reorder", { content }),
  nextFile: (path: string, natural: boolean) =>
    invoke<string | null>("find_next", { path, natural }),
  prevFile: (path: string, natural: boolean) =>
    invoke<string | null>("find_prev", { path, natural }),
  loadStore: () => invoke<StoreData>("load_store"),
  saveStore: (data: StoreData) => invoke<void>("save_store", { data }),
  setTitle: (title: string) => invoke<void>("set_window_title", { title }),
  hideToTray: () => invoke<void>("hide_to_tray"),
  exitApp: () => invoke<void>("exit_app"),
  takePendingOpens: () => invoke<string[]>("take_pending_opens"),
  setKeepAwake: (on: boolean) => invoke<void>("set_keep_awake", { on }),
  // 沉浸态系统状态栏显隐（iOS 生效，桌面/浏览器后端 no-op 自门控）
  setStatusBarHidden: (hidden: boolean) => invoke<void>("set_status_bar_hidden", { hidden }),
  getPlatform: () => invoke<PlatformInfo>("get_platform"),
  getAppVersion: () => invoke<string>("get_app_version"),

  /* 书库导入（移动端，票 14）：picker 副本拷入书库，返回存储路径令牌。
     路径是不透明令牌：令牌只能原样传回后端，TS 不得拼路径 */
  importFiles: (paths: string[], dest?: string) =>
    invoke<string[]>("import_files", { paths, dest: dest ?? null }),
  /** 单文件导入（移动端打开/装插件的共用缝）：返回首个落点令牌 */
  importToLibrary: async (path: string, dest?: string): Promise<string> => {
    const imported = await invoke<string[]>("import_files", {
      paths: [path],
      dest: dest ?? null,
    });
    return imported[0];
  },
  getLibraryDir: () => invoke<string>("get_library_dir"),

  /* 原地文件（票 15，ADR 0002）：Files.app「用 Read4Ever 打开」的原地记录。
     路径是不透明令牌（绝对路径），原样保存原样传回 */
  listInplaceFiles: () => invoke<FileEntry[]>("list_inplace_files"),
  forgetInplaceFile: (path: string) => invoke<boolean>("forget_inplace_file", { path }),

  /* 文件夹侧栏 */
  listDir: (path: string, natural: boolean) =>
    invoke<FileEntry[]>("list_dir", { path, natural }),
  trashPath: (path: string) => invoke<void>("trash_path", { path }),
  moveTo: (from: string, toDir: string) => invoke<string>("move_path", { from, toDir }),
  renamePath: (from: string, newName: string) =>
    invoke<string>("rename_path", { from, newName }),
  makeDir: (parent: string, name: string) => invoke<string>("make_dir", { parent, name }),

  /* 二进制读取（插件用；命令返回 tauri ipc Response → ArrayBuffer） */
  readFileBytes: (path: string) => invoke<ArrayBuffer>("read_file_bytes", { path }),
  readZipBytes: (path: string, entryName: string) =>
    invoke<ArrayBuffer>("read_zip_entry_bytes", { path, entryName }),

  /* 外部插件包（.rbplugin） */
  listPlugins: () => invoke<PluginPkgInfo[]>("list_plugins"),
  installPlugin: (zipPath: string) => invoke<PluginPkgInfo>("install_plugin", { zipPath }),
  uninstallPlugin: (id: string) => invoke<void>("uninstall_plugin", { id }),
  readPluginFile: (id: string, name: string) =>
    invoke<ArrayBuffer>("read_plugin_file", { id, name }),

  /* SMB 远程 */
  smbPutServers: (servers: SmbServer[]) =>
    invoke<void>("smb_put_servers", { servers }),
  smbTest: (server: SmbServer) => invoke<string>("smb_test_connection", { server }),
  smbListDir: (path: string, natural: boolean) =>
    invoke<SmbFileEntry[]>("smb_list_dir", { path, natural }),
  smbCacheFile: (path: string) => invoke<string>("smb_cache_file", { path }),
  smbCachedStatus: (path: string) => invoke<SmbCacheStatus>("smb_cached_status", { path }),
  smbClearCache: () => invoke<number>("smb_clear_cache"),
  smbDelete: (path: string) => invoke<void>("smb_delete", { path }),
  smbRename: (path: string, newName: string) =>
    invoke<void>("smb_rename", { path, newName }),
  smbMove: (path: string, toDir: string) =>
    invoke<void>("smb_move", { path, toDir }),
  smbMkdir: (parent: string, name: string) =>
    invoke<void>("smb_mkdir", { parent, name }),

  /* 文件对话框（iOS picker 返回 file:// 前缀串，统一剥掉） */
  pickOpenFile: async (extraExts: string[] = []): Promise<string | null> => {
    const f = await open({
      multiple: false,
      filters: [{ name: "可打开的文件", extensions: ["txt", "zip", ...extraExts] }],
    });
    return typeof f === "string" ? stripFileScheme(f) : null;
  },
  pickDirectory: async (): Promise<string | null> => {
    const d = await open({ directory: true, multiple: false });
    return typeof d === "string" ? stripFileScheme(d) : null;
  },
  pickSaveFile: async (defaultName: string): Promise<string | null> => {
    const f = await save({
      defaultPath: defaultName,
      filters: [{ name: "文本文件", extensions: ["txt"] }],
    });
    return typeof f === "string" ? stripFileScheme(f) : null;
  },
  pickPluginFile: async (): Promise<string | null> => {
    const f = await open({
      multiple: false,
      filters: [{ name: "Read4Ever 插件包", extensions: ["rbplugin", "zip"] }],
    });
    return typeof f === "string" ? stripFileScheme(f) : null;
  },
  pickAudioFiles: async (): Promise<string[] | null> => {
    const f = await open({
      multiple: true,
      filters: [{ name: "音频文件", extensions: ["mp3", "m4a", "aac", "flac", "ogg", "opus", "wav"] }],
    });
    return Array.isArray(f) ? f.map(stripFileScheme) : null;
  },
};
