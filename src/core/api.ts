import type {
  BackupEntry,
  BackupInfo,
  BasicData,
  Bootstrap,
  Crew,
  CrewInput,
  DashboardStats,
  HazardLedgerRow,
  HazardReviewInput,
  Signature,
  SignatureInput,
  ImportReport,
  Inspection,
  InspectionBootstrap,
  InspectionInput,
  InspectionKind,
  Location,
  LocationInput,
  LogHazardPromoteInput,
  Org,
  OrgDept,
  OrgDeptInput,
  OrgDeleteReport,
  OrgPost,
  OrgPostInput,
  OrgStructure,
  OrgInput,
  Penalty,
  PenaltyAccount,
  PenaltyAccountInput,
  PenaltyBootstrap,
  PenaltyConfig,
  PenaltyInput,
  Person,
  PersonInput,
  Project,
  ProjectInput,
  ProjectUsage,
  SafetyLog,
  SafetyLogInput,
  PluginListResult,
  KbScanResult,
  ToolWindowRef,
  TplScanResult,
  PluginEntry,
  HazardWorkBootstrap,
  HazardWorkDef,
  HazardWorkDefInput,
  HazardWorkEntry,
  HazardWorkInput,
  HazardVerdict,
  HazardImportReport,
  UpdateInfo,
  UpdateApplyResult,
  UpdateDownloadResult,
} from './types';
import { mockApi } from './mock';

/** 是否运行在 Tauri 宿主内 */
export const isTauri = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** 这些命令会写库：界面自己写完要记一笔，免得把「自己刚写的」当成外部改动又刷一次 */
const WRITE_CMDS = new Set([
  'safety_log_save',
  'safety_log_delete',
  'signature_save',
  'signature_delete',
  'project_save',
  'project_select',
  'project_archive',
  'project_delete',
  'org_save',
  'org_delete',
  'org_dept_save',
  'org_dept_delete',
  'org_post_save',
  'org_post_delete',
  'person_save',
  'person_delete',
  'crew_save',
  'crew_delete',
  'location_save',
  'location_delete',
  'basic_import',
  'basic_import_xlsx',
  'penalty_save',
  'penalty_delete',
  'penalty_account_save',
  'penalty_account_delete',
  'penalty_config_save',
  'inspect_save',
  'inspect_delete',
  'hazard_review',
  'log_hazard_promote',
  'backup_create',
  'backup_daily',
  'backup_restore',
  /* 插件写 plugin_kv 也算自己写的：插件每次边填边存都会动库，
     不记这一笔，4 秒后外部改动检测会把插件自己的保存当成"库被外部改了" */
  'plugin_data_set',
  'plugin_data_delete',
  /* 危大工程台账：三张写命令同理，别让自己保存完弹「库被外部改了」 */
  'hw_save',
  'hw_delete',
  'hw_def_save',
  'hw_def_delete',
  'hw_import_xlsx',
  /* 机构图的界面设置也落库（tool_state），同样算自己写 */
  'ui_state_set',
]);

let lastSelfWrite = 0;

/** 界面最近一次自己写库的时刻（毫秒时间戳），外部改动检测据此排除自写 */
export const lastSelfWriteAt = (): number => lastSelfWrite;

const invokeCore = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  const { invoke } = await import('@tauri-apps/api/core');
  const out = await invoke<T>(cmd, args);
  if (WRITE_CMDS.has(cmd)) lastSelfWrite = Date.now();
  return out;
};

/** 插件资源地址：plugin://localhost/<id>/<相对路径> */
export const pluginUrl = (id: string, file: string): string => {
  if (!isTauri()) return '';
  return `http://plugin.localhost/${encodeURIComponent(id)}/${file
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
};

/**
 * 照片值 → 能直接塞进 `<img src>` 的地址。
 * v11 起库里存的是 `photos/xxx.jpg` 相对路径，字节在 data\photos\ 下，
 * 由 Rust 侧注册的 urbsafe 协议服务；老数据仍是 data URL，原样用。
 * （Windows 上自定义协议的地址形态是 http://<scheme>.localhost/…）
 */
export const photoUrl = (value: string): string => {
  const v = (value ?? '').trim();
  if (!v || v.startsWith('data:') || v.startsWith('http') || v.startsWith('blob:')) return v;
  if (!isTauri()) return v;
  const [dir, ...rest] = v.split('/');
  return `http://urbsafe.localhost/${encodeURIComponent(dir)}/${rest
    .map(encodeURIComponent)
    .join('/')}`;
};


/* ==========================================================================
   对外统一 API：Tauri 内走 IPC，浏览器内走 Mock
   ========================================================================== */

export const api = {
  bootstrap: (): Promise<Bootstrap> =>
    isTauri() ? invokeCore<Bootstrap>('bootstrap') : mockApi.bootstrap(),

  dashboardStats: (): Promise<DashboardStats> =>
    isTauri() ? invokeCore<DashboardStats>('dashboard_stats') : mockApi.dashboardStats(),

  /* 安全日志 */
  safetyLogList: (from?: string, to?: string): Promise<SafetyLog[]> =>
    isTauri()
      ? invokeCore<SafetyLog[]>('safety_log_list', { from, to })
      : mockApi.safetyLogList(from, to),

  safetyLogSave: (input: SafetyLogInput): Promise<SafetyLog> =>
    isTauri() ? invokeCore<SafetyLog>('safety_log_save', { input }) : mockApi.safetyLogSave(input),

  safetyLogDelete: (id: string): Promise<void> =>
    isTauri() ? invokeCore<void>('safety_log_delete', { id }) : mockApi.safetyLogDelete(id),

  /** 导出 PDF：scope = day（单日）/ month（整月：封面 + 当月每日），key = 2026-12-10 或 2026-12 */
  safetyLogExport: (scope: 'day' | 'month', key: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('safety_log_export', { scope, key })
      : mockApi.safetyLogExport(),

  /** 电子签名：按姓名取用，导出 PDF 时打印在签名行 */
  signatureList: (): Promise<Signature[]> =>
    isTauri() ? invokeCore<Signature[]>('signature_list') : mockApi.signatureList(),

  signatureSave: (input: SignatureInput): Promise<Signature> =>
    isTauri() ? invokeCore<Signature>('signature_save', { input }) : mockApi.signatureSave(input),

  signatureDelete: (name: string): Promise<void> =>
    isTauri() ? invokeCore<void>('signature_delete', { name }) : mockApi.signatureDelete(name),

  revealFile: (path: string): Promise<void> =>
    isTauri() ? invokeCore<void>('reveal_file', { path }) : mockApi.revealFile(),

  /* 工具独立窗口：导航里把工具拖出宿主，功能与导航里完全一致，只是换了个窗口画 */
  toolWindowOpen: (tool: string, title: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('tool_window_open', { tool, title })
      : Promise.reject(new Error('浏览器预览没有独立窗口，请在桌面端操作')),

  /** 同上，并把窗口开在「松手的地方」：x / y 是宿主页面里的 CSS 坐标，innerW 是页面 CSS 宽度 */
  toolWindowOpenAt: (
    tool: string,
    title: string,
    x: number,
    y: number,
    innerW: number,
  ): Promise<string> =>
    isTauri()
      ? invokeCore<string>('tool_window_open_at', { tool, title, x, y, innerW })
      : Promise.reject(new Error('浏览器预览没有独立窗口，请在桌面端操作')),

  toolWindowList: (): Promise<ToolWindowRef[]> =>
    isTauri() ? invokeCore<ToolWindowRef[]>('tool_window_list') : Promise.resolve([]),

  /* 自由拖拽：一越过侧栏就把手势交棒给宿主（网页拿不到窗口外的指针位置，
     也画不出窗口外的卡片），宿主按系统光标搬一张小卡，松手就地开窗。 */
  toolDragStart: (input: {
    tool: string;
    title: string;
    name: string;
    icon: string;
    sidebarRight: number;
    innerW: number;
  }): Promise<void> =>
    isTauri()
      ? invokeCore<void>('tool_drag_start', input)
      : Promise.reject(new Error('浏览器预览没有独立窗口，请在桌面端操作')),

  toolWindowClose: (tool: string): Promise<void> =>
    isTauri() ? invokeCore<void>('tool_window_close', { tool }) : Promise.resolve(),

  /** 库文件最近改动时间（毫秒）：用来发现「外部（CLI / agent）改过库」 */
  dbStamp: (): Promise<number> =>
    isTauri() ? invokeCore<number>('db_stamp') : Promise.resolve(0),

  /**
   * SQLite `PRAGMA data_version`：只有**别的连接**写过库时才变，本进程自己的保存不改变它。
   * 界面用它判断有没有外部改动——比文件时间戳准，不需要「自写宽限」这种补丁。
   */
  dbVersion: (): Promise<number> =>
    isTauri() ? invokeCore<number>('db_version') : Promise.resolve(0),

  /* 插件：plugins\<id>\ 下一个文件夹就是一个工具，见 docs\插件开发指南.md */
  pluginList: (): Promise<PluginListResult> =>
    isTauri()
      ? invokeCore<PluginListResult>('plugin_list')
      : Promise.resolve({ plugins: [], problems: [] }),

  /** 知识库：程序目录 knowledge\ 下的 markdown，只读；由插件「知识合集」渲染 */
  kbScan: (): Promise<KbScanResult> =>
    isTauri()
      ? invokeCore<KbScanResult>('kb_scan')
      : Promise.resolve({ dir: 'knowledge', exists: false, docs: [], folders: [], problems: [] }),

  /** 知识库分类改名：真改 knowledge 下的文件夹名，返回改名后的相对路径 */
  kbRenameFolder: (from: string, to: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('kb_rename_folder', { from, to })
      : Promise.reject(new Error('浏览器预览无法重命名知识库文件夹')),

  /* 资料模板：程序目录 `资料模板\` 下的文件，只列不预览；由插件「资料模板」渲染 */
  tplScan: (): Promise<TplScanResult> =>
    isTauri()
      ? invokeCore<TplScanResult>('tpl_scan')
      : Promise.resolve({ dir: '资料模板', exists: false, files: [], folders: [], problems: [] }),

  /** 打开资料模板根目录（不存在时宿主先建） */
  tplOpenDir: (): Promise<string> =>
    isTauri()
      ? invokeCore<string>('tpl_open_dir')
      : Promise.reject(new Error('浏览器预览无法打开资料模板目录')),

  /** 在资源管理器里定位一个模板文件（文件夹则直接打开它） */
  tplReveal: (path: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('tpl_reveal', { path })
      : Promise.reject(new Error('浏览器预览无法打开所在目录')),

  /** 文件 / 文件夹改名（只改名字，不挪位置），返回改名后的相对路径 */
  tplRename: (from: string, to: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('tpl_rename', { from, to })
      : Promise.reject(new Error('浏览器预览无法重命名模板')),

  /** 删除文件 / 文件夹（宿主挪进 `_已删除\`），返回挪过去后的相对路径 */
  tplDelete: (path: string, stamp: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('tpl_delete', { path, stamp })
      : Promise.reject(new Error('浏览器预览无法删除模板')),

  pluginDataGet: (plugin: string, key: string): Promise<string | null> =>
    isTauri()
      ? invokeCore<string | null>('plugin_data_get', { plugin, key })
      : Promise.resolve(null),

  pluginDataSet: (plugin: string, key: string, value: string): Promise<void> =>
    isTauri()
      ? invokeCore<void>('plugin_data_set', { plugin, key, value })
      : Promise.resolve(),

  pluginDataList: (plugin: string): Promise<PluginEntry[]> =>
    isTauri() ? invokeCore<PluginEntry[]>('plugin_data_list', { plugin }) : Promise.resolve([]),

  pluginDataDelete: (plugin: string, key: string): Promise<void> =>
    isTauri()
      ? invokeCore<void>('plugin_data_delete', { plugin, key })
      : Promise.resolve(),

  /** 打开导出目录：返回目录路径，界面不用，失败时抛错（宿主 1.5 秒内同一目录只开一次） */
  openExportsDir: (): Promise<string> =>
    isTauri()
      ? invokeCore<string>('open_exports_dir')
      : Promise.reject(new Error('浏览器预览无法打开导出目录')),

  /** 打开知识库目录（程序目录 knowledge\）：目录不存在时宿主会先建出来 */
  openKnowledgeDir: (): Promise<string> =>
    isTauri()
      ? invokeCore<string>('open_kb_dir')
      : Promise.reject(new Error('浏览器预览无法打开知识库目录')),

  /** 用系统浏览器打开外链（插件「资料清单」的编制依据）。浏览器预览退回新标签页 */
  openUrl: (url: string): Promise<void> =>
    isTauri()
      ? invokeCore<void>('open_url', { url })
      : Promise.resolve(window.open(url, '_blank', 'noopener')).then(() => undefined),

  /* 软件更新 */
  appVersion: (): Promise<string> =>
    isTauri() ? invokeCore<string>('app_version') : mockApi.appVersion(),

  /** 查 GitHub 最新发布；有新版时带回便携包地址与大小 */
  updateCheck: (): Promise<UpdateInfo> =>
    isTauri() ? invokeCore<UpdateInfo>('update_check') : mockApi.updateCheck(),

  /** 把更新包下载到 `data\updates\`（不自动替换正在运行的程序） */
  updateDownload: (url: string, name: string): Promise<UpdateDownloadResult> =>
    isTauri()
      ? invokeCore<UpdateDownloadResult>('update_download', { url, name })
      : mockApi.updateDownload(),

  /** 解压已下载的更新包覆盖程序目录（跳过 data\，旧 exe 留 .old-* 备份） */
  updateApply: (name: string): Promise<UpdateApplyResult> =>
    isTauri()
      ? invokeCore<UpdateApplyResult>('update_apply', { name })
      : mockApi.updateApply(),

  /** 重启程序使新版本生效 */
  updateRestart: (): Promise<void> =>
    isTauri() ? invokeCore<void>('update_restart') : Promise.resolve(),

  /** 照片 / 签名 → data URL：插件做签名贴图用，不自己拼自定义协议（R5） */
  mediaDataUrl: (path: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('media_data_url', { path })
      : Promise.reject(new Error('浏览器预览读不到签名图片')),

  /* 基础数据 */
  basicData: (): Promise<BasicData> =>
    isTauri() ? invokeCore<BasicData>('basic_data') : mockApi.basicData(),

  projectSave: (input: ProjectInput): Promise<Project> =>
    isTauri() ? invokeCore<Project>('project_save', { input }) : mockApi.projectSave(input),

  projectList: (): Promise<Project[]> =>
    isTauri() ? invokeCore<Project[]>('project_list') : mockApi.projectList(),

  projectSelect: (id: string): Promise<Project> =>
    isTauri() ? invokeCore<Project>('project_select', { id }) : mockApi.projectSelect(id),

  projectArchive: (id: string, archived: boolean): Promise<Project> =>
    isTauri()
      ? invokeCore<Project>('project_archive', { id, archived })
      : mockApi.projectArchive(id, archived),

  projectUsage: (id: string): Promise<ProjectUsage> =>
    isTauri() ? invokeCore<ProjectUsage>('project_usage', { id }) : mockApi.projectUsage(id),

  projectDelete: (id: string): Promise<void> =>
    isTauri() ? invokeCore<void>('project_delete', { id }) : mockApi.projectDelete(id),

  orgSave: (input: OrgInput): Promise<Org> =>
    isTauri() ? invokeCore<Org>('org_save', { input }) : mockApi.orgSave(input),

  orgDelete: (id: string): Promise<void> =>
    isTauri() ? invokeCore<void>('org_delete', { id }) : mockApi.orgDelete(id),

  orgStructure: (projectId: string): Promise<OrgStructure> =>
    isTauri()
      ? invokeCore<OrgStructure>('org_structure', { projectId })
      : mockApi.orgStructure(projectId),

  orgDeptSave: (input: OrgDeptInput): Promise<OrgDept> =>
    isTauri() ? invokeCore<OrgDept>('org_dept_save', { input }) : mockApi.orgDeptSave(input),

  orgDeptDelete: (id: string): Promise<OrgDeleteReport> =>
    isTauri()
      ? invokeCore<OrgDeleteReport>('org_dept_delete', { id })
      : mockApi.orgDeptDelete(id),

  orgPostSave: (input: OrgPostInput): Promise<OrgPost> =>
    isTauri() ? invokeCore<OrgPost>('org_post_save', { input }) : mockApi.orgPostSave(input),

  orgPostDelete: (id: string): Promise<OrgDeleteReport> =>
    isTauri()
      ? invokeCore<OrgDeleteReport>('org_post_delete', { id })
      : mockApi.orgPostDelete(id),

  personSave: (input: PersonInput): Promise<Person> =>
    isTauri() ? invokeCore<Person>('person_save', { input }) : mockApi.personSave(input),

  personDelete: (id: string): Promise<void> =>
    isTauri() ? invokeCore<void>('person_delete', { id }) : mockApi.personDelete(id),

  crewSave: (input: CrewInput): Promise<Crew> =>
    isTauri() ? invokeCore<Crew>('crew_save', { input }) : mockApi.crewSave(input),

  crewDelete: (id: string): Promise<void> =>
    isTauri() ? invokeCore<void>('crew_delete', { id }) : mockApi.crewDelete(id),

  locationSave: (input: LocationInput): Promise<Location> =>
    isTauri() ? invokeCore<Location>('location_save', { input }) : mockApi.locationSave(input),

  locationDelete: (id: string): Promise<void> =>
    isTauri() ? invokeCore<void>('location_delete', { id }) : mockApi.locationDelete(id),

  /* 危大工程台账：8 类判据 + 自建分部分项 + 台账行 */
  hwBootstrap: (): Promise<HazardWorkBootstrap> =>
    isTauri() ? invokeCore<HazardWorkBootstrap>('hw_bootstrap') : mockApi.hwBootstrap(),

  hwSave: (input: HazardWorkInput): Promise<HazardWorkEntry> =>
    isTauri() ? invokeCore<HazardWorkEntry>('hw_save', { input }) : mockApi.hwSave(input),

  hwDelete: (id: string): Promise<void> =>
    isTauri() ? invokeCore<void>('hw_delete', { id }) : mockApi.hwDelete(id),

  hwDefSave: (input: HazardWorkDefInput): Promise<HazardWorkDef> =>
    isTauri() ? invokeCore<HazardWorkDef>('hw_def_save', { input }) : mockApi.hwDefSave(input),

  hwDefDelete: (id: string): Promise<void> =>
    isTauri() ? invokeCore<void>('hw_def_delete', { id }) : mockApi.hwDefDelete(id),

  hwPreview: (code: string, params: Record<string, number>): Promise<HazardVerdict> =>
    isTauri() ? invokeCore<HazardVerdict>('hw_preview', { code, params }) : mockApi.hwPreview(code, params),

  /** Excel 批量导入：bytes 是 .xlsx 内容，dryRun 只试运行 */
  hwImportXlsx: (bytes: number[], dryRun: boolean): Promise<HazardImportReport> =>
    isTauri()
      ? invokeCore<HazardImportReport>('hw_import_xlsx', { bytes, dryRun })
      : mockApi.hwImportXlsx(),

  /** 写出导入模板，返回文件路径 */
  hwImportTemplate: (): Promise<string> =>
    isTauri() ? invokeCore<string>('hw_import_template') : mockApi.hwImportTemplate(),

  /* 基础数据导入 / 导出（给 agent 与批量录入用） */
  basicExport: (): Promise<string> =>
    isTauri() ? invokeCore<string>('basic_export') : mockApi.basicExport(),

  basicExportFile: (): Promise<string> =>
    isTauri() ? invokeCore<string>('basic_export_file') : mockApi.basicExportFile(),

  basicImport: (json: string, dryRun: boolean): Promise<ImportReport> =>
    isTauri()
      ? invokeCore<ImportReport>('basic_import', { json, dryRun })
      : mockApi.basicImport(json, dryRun),

  /** Excel 批量导入：bytes 是 .xlsx 文件内容，走与 JSON 导入同一套 upsert */
  basicImportXlsx: (bytes: number[], dryRun: boolean): Promise<ImportReport> =>
    isTauri()
      ? invokeCore<ImportReport>('basic_import_xlsx', { bytes, dryRun })
      : Promise.reject(new Error('浏览器预览不能读 Excel，请在桌面端导入')),

  /** 写出 Excel 导入模板，返回文件路径 */
  basicImportTemplate: (): Promise<string> =>
    isTauri()
      ? invokeCore<string>('basic_import_template')
      : Promise.reject(new Error('浏览器预览不能写文件，请在桌面端使用')),

  /** 把 CSV 落到 exports\<category>\<fileName>（台账 / 通讯录） */
  saveTextExport: (category: string, fileName: string, content: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('save_text_export', { category, fileName, content })
      : Promise.reject(new Error('浏览器预览不能写文件，请在桌面端导出')),

  /** 写二进制导出（插件生成的真 .docx 等），内容是 base64 */
  saveBinaryExport: (category: string, fileName: string, base64: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('save_binary_export', { category, fileName, base64 })
      : Promise.reject(new Error('浏览器预览不能写文件，请在桌面端导出')),

  /** 打印用 HTML 直接出 PDF（Edge 无头打印，不弹打印窗口） */
  savePdfExport: (category: string, fileName: string, html: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('save_pdf_export', { category, fileName, html })
      : Promise.reject(new Error('浏览器预览不能写文件，请在桌面端导出')),

  /** 读界面设置（tool_state 键值）；没有就返回空串，浏览器预览落 localStorage */
  uiStateGet: (toolId: string, key: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('ui_state_get', { toolId, key })
      : Promise.resolve(localStorage.getItem(`ui:${toolId}:${key}`) ?? ''),

  /** 写界面设置（tool_state 键值） */
  uiStateSet: (toolId: string, key: string, value: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('ui_state_set', { toolId, key, value })
      : Promise.resolve(
          (() => {
            localStorage.setItem(`ui:${toolId}:${key}`, value);
            return '';
          })(),
        ),

  /* 安全违约处罚单 */
  penaltyBootstrap: (today: string): Promise<PenaltyBootstrap> =>
    isTauri()
      ? invokeCore<PenaltyBootstrap>('penalty_bootstrap', { today })
      : mockApi.penaltyBootstrap(today),

  penaltySave: (input: PenaltyInput): Promise<Penalty> =>
    isTauri() ? invokeCore<Penalty>('penalty_save', { input }) : mockApi.penaltySave(input),

  penaltyDelete: (id: string): Promise<void> =>
    isTauri() ? invokeCore<void>('penalty_delete', { id }) : mockApi.penaltyDelete(id),

  /** kind: word | pdf，返回导出文件路径 */
  penaltyExport: (id: string, kind: 'word' | 'pdf'): Promise<string> =>
    isTauri()
      ? invokeCore<string>('penalty_export', { id, kind })
      : mockApi.penaltyExport(),

  penaltyAccountSave: (input: PenaltyAccountInput): Promise<PenaltyAccount> =>
    isTauri()
      ? invokeCore<PenaltyAccount>('penalty_account_save', { input })
      : mockApi.penaltyAccountSave(input),

  penaltyAccountDelete: (id: string): Promise<void> =>
    isTauri()
      ? invokeCore<void>('penalty_account_delete', { id })
      : mockApi.penaltyAccountDelete(id),

  penaltyConfigSave: (logo: string, header?: string): Promise<PenaltyConfig> =>
    isTauri()
      ? invokeCore<PenaltyConfig>('penalty_config_save', { logo, header: header ?? null })
      : mockApi.penaltyConfigSave(logo, header),

  /* 检查记录：一次检查生成三张表 */
  inspectBootstrap: (today: string): Promise<InspectionBootstrap> =>
    isTauri()
      ? invokeCore<InspectionBootstrap>('inspect_bootstrap', { today })
      : mockApi.inspectBootstrap(today),

  inspectSave: (input: InspectionInput): Promise<Inspection> =>
    isTauri() ? invokeCore<Inspection>('inspect_save', { input }) : mockApi.inspectSave(input),

  /** 改了检查日期就按新日期重取编号（编号跟随日期） */
  inspectNextSerial: (date: string): Promise<string> =>
    isTauri()
      ? invokeCore<string>('inspect_next_serial', { date })
      : mockApi.inspectBootstrap(date).then((b) => b.nextSerial),

  inspectDelete: (id: string): Promise<void> =>
    isTauri() ? invokeCore<void>('inspect_delete', { id }) : mockApi.inspectDelete(id),

  /** kind: record | notice | reply，format: word | pdf，返回导出文件路径 */
  inspectExport: (id: string, kind: InspectionKind, format: 'word' | 'pdf'): Promise<string> =>
    isTauri()
      ? invokeCore<string>('inspect_export', { id, kind, format })
      : mockApi.inspectExport(),

  /** 把一条检查记录打包成可导入的文件（发给同事），返回文件路径 */
  inspectShareOut: (id: string): Promise<string> =>
    isTauri() ? invokeCore<string>('inspect_share_out', { id }) : mockApi.inspectShareOut(),

  /** 导入同事发来的记录文件：作为一条新记录存进当前工程 */
  inspectShareIn: (json: string): Promise<Inspection> =>
    isTauri() ? invokeCore<Inspection>('inspect_share_in', { json }) : mockApi.inspectShareIn(),

  /* 隐患台账 */
  hazardLedger: (): Promise<HazardLedgerRow[]> =>
    isTauri() ? invokeCore<HazardLedgerRow[]>('hazard_ledger') : mockApi.hazardLedger(),

  hazardReview: (input: HazardReviewInput): Promise<HazardLedgerRow> =>
    isTauri()
      ? invokeCore<HazardLedgerRow>('hazard_review', { input })
      : mockApi.hazardReview(input),

  /** 安全日志里的隐患转进台账（重复点不会多出一行） */
  logHazardPromote: (input: LogHazardPromoteInput): Promise<HazardLedgerRow> =>
    isTauri()
      ? invokeCore<HazardLedgerRow>('log_hazard_promote', { input })
      : Promise.reject(new Error('浏览器预览不支持立账，请在桌面端操作')),

  /* 数据备份 / 恢复 */
  backupInfo: (): Promise<BackupInfo> =>
    isTauri() ? invokeCore<BackupInfo>('backup_info') : mockApi.backupInfo(),

  /** stamp：本地时间 `YYYYMMDD-HHMMSS`，由界面给，文件名才好看 */
  backupCreate: (stamp: string): Promise<BackupEntry> =>
    isTauri() ? invokeCore<BackupEntry>('backup_create', { stamp }) : mockApi.backupCreate(),

  /**
   * 每日首次启动的自动备份：date 是本地日期 `YYYYMMDD`。
   * 当天已经备过就返回 null，不做任何事。
   */
  backupDaily: (date: string): Promise<BackupEntry | null> =>
    isTauri() ? invokeCore<BackupEntry | null>('backup_daily', { date }) : mockApi.backupDaily(),

  backupRestore: (name: string): Promise<void> =>
    isTauri() ? invokeCore<void>('backup_restore', { name }) : mockApi.backupRestore(),

  backupOpenDir: (): Promise<string> =>
    isTauri() ? invokeCore<string>('backup_open_dir') : mockApi.backupOpenDir(),

  appRestart: (): Promise<void> =>
    isTauri() ? invokeCore<void>('app_restart') : mockApi.appRestart(),
};
