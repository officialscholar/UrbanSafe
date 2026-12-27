/* 资料模板 —— UrbanSafe 插件：程序目录 `资料模板\` 里的模板文件，**只列不预览**
 *
 * 定位：模板文件（检查表、交底、方案、台账样式）按**文件夹分类**放在程序目录
 * `资料模板\` 里，重开软件就在导航「工作台 → 资料模板」里看到。
 *
 * 插件自己碰不到文件系统（`plugin://` 只解析到 `plugins\<id>\`），所以：
 *   * 清单来自宿主命令 `tpl_scan`（urbsafe-core/src/tpl.rs）；
 *   * 改名 / 删除 / 打开目录 / 定位文件分别走 `tpl_rename`、`tpl_delete`、
 *     `tpl_open_dir`、`tpl_reveal`。
 * 删除不是真删：宿主把文件挪进同目录的 `_回收站\`（界面叫「回收站」），`_` 前缀天然不进列表，
 * 用户还能在资源管理器里手工找回。
 * 文件类型与大小都不设限——模板可能是 docx / xlsx / pdf / dwg，宿主一个字节都不碰正文。
 */
(function () {
  'use strict';

  var ID = 'doc-templates';
  /* 折起了哪些分类（文件夹相对路径数组）：localStorage 主存、plugin_kv 备份 */
  var FOLD_KEY = 'collapsed';
  var LS_FOLD = 'doc-templates:collapsed';
  /* 左栏（目录区）宽度：拖动分隔条改，localStorage 主存、plugin_kv 备份，下次打开还是这个宽度 */
  var W_KEY = 'treeWidth';
  var LS_W = 'doc-templates:treeWidth';
  var W_DEF = 380;
  var W_MIN = 240;
  var W_MAX = 760;

  /* ============================ 小工具 ============================ */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function fmtTime(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    if (isNaN(d.getTime())) return '';
    return (
      d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
    );
  }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10 * 1024 ? 1 : 0) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  /** 删除时间戳（本地时间 `20261227-1530`）：宿主只做白名单过滤，不引时间库 */
  function stamp() {
    var d = new Date();
    return (
      '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
      '-' + pad2(d.getHours()) + pad2(d.getMinutes())
    );
  }

  /** 扩展名 → 角标文案与配色分组（只是观感，不改任何行为） */
  function kindOf(ext) {
    var e = String(ext || '').toLowerCase();
    if (e === 'doc' || e === 'docx' || e === 'wps' || e === 'rtf' || e === 'md' || e === 'txt') {
      return { label: e ? e.slice(0, 4) : '文', cls: 'is-doc' };
    }
    if (e === 'xls' || e === 'xlsx' || e === 'csv' || e === 'et') {
      return { label: e.slice(0, 4), cls: 'is-sheet' };
    }
    if (e === 'ppt' || e === 'pptx' || e === 'dps') return { label: e.slice(0, 4), cls: 'is-deck' };
    if (e === 'pdf') return { label: 'pdf', cls: 'is-pdf' };
    if (e === 'png' || e === 'jpg' || e === 'jpeg' || e === 'gif' || e === 'webp' || e === 'bmp') {
      return { label: e.slice(0, 4), cls: 'is-img' };
    }
    if (e === 'dwg' || e === 'dxf' || e === 'dwt') return { label: e.slice(0, 3), cls: 'is-cad' };
    if (e === 'zip' || e === 'rar' || e === '7z') return { label: e.slice(0, 3), cls: 'is-zip' };
    return { label: e ? e.slice(0, 3) : '文件', cls: 'is-other' };
  }

  /* ============================ 界面 ============================ */

  UrbanSafePlugins.register({
    id: ID,
    render: function (el, ctx) {
      var api = (ctx && ctx.api) || {};
      var data = (ctx && ctx.data) || null;

      var root = document.createElement('div');
      root.className = 'tpl';
      root.innerHTML =
        '<div class="tpl-bar">' +
        '  <input type="search" class="tpl-q" data-q placeholder="搜索模板名称" aria-label="搜索模板名称" />' +
        '  <div class="tpl-stat" data-stat></div>' +
        '  <button type="button" class="tpl-btn" data-act="reload" title="重新扫描 资料模板 文件夹">刷新</button>' +
        '  <button type="button" class="tpl-btn is-primary" data-act="folder" title="在资源管理器里打开 资料模板 文件夹">打开文件夹</button>' +
        '</div>' +
        '<div class="tpl-body">' +
        '  <div class="tpl-tree" data-tree></div>' +
        '  <div class="tpl-split" data-split role="separator" aria-orientation="vertical" tabindex="0"' +
        '       aria-label="拖动调整目录宽度" aria-valuemin="' + W_MIN + '" aria-valuemax="' + W_MAX +
        '" aria-valuenow="' + W_DEF + '" title="拖动调整目录宽度（双击恢复默认）"></div>' +
        '  <div class="tpl-detail" data-detail></div>' +
        '</div>' +
        '<div class="tpl-toast" data-toast hidden role="status" aria-live="polite"></div>';
      el.appendChild(root);

      var qEl = root.querySelector('[data-q]');
      var statEl = root.querySelector('[data-stat]');
      var treeEl = root.querySelector('[data-tree]');
      var detailEl = root.querySelector('[data-detail]');
      var bodyEl = root.querySelector('.tpl-body');
      var splitEl = root.querySelector('[data-split]');

      var files = [];
      var folders = [];
      var dir = '资料模板';
      var exists = false;
      var problems = [];
      var curId = '';
      var query = '';
      var collapsed = readCollapsed();
      var renaming = '';
      var pendingDel = '';
      var busy = false;
      var alive = true;
      var toastTimer = 0;

      /* --- 折起状态 --- */
      function readCollapsed() {
        var out = {};
        try {
          JSON.parse(window.localStorage.getItem(LS_FOLD) || '[]').forEach(function (p) {
            if (p) out[String(p)] = true;
          });
        } catch (e) {
          /* 读不出来就全展开 */
        }
        return out;
      }

      function saveCollapsed() {
        var arr = Object.keys(collapsed).filter(function (k) {
          return collapsed[k];
        });
        try {
          window.localStorage.setItem(LS_FOLD, JSON.stringify(arr));
        } catch (e) {
          /* 存不上只影响下次展开状态 */
        }
        if (!data || typeof data.set !== 'function') return;
        try {
          Promise.resolve(data.set(FOLD_KEY, JSON.stringify(arr))).catch(function () {});
        } catch (e) {
          /* 同上 */
        }
      }

      function toast(msg) {
        var box = root.querySelector('[data-toast]');
        if (!box) return;
        box.textContent = msg;
        box.hidden = false;
        window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(function () {
          box.hidden = true;
        }, 3600);
      }

      /* --- 左栏宽度：拖动分隔条 / ← → 键 / 双击复位，值长期记住 --- */
      function clampW(w) {
        var room = (bodyEl ? bodyEl.clientWidth : 0) - 320; /* 右栏至少留 320px */
        var max = Math.min(W_MAX, Math.max(W_MIN, room > 0 ? room : W_MAX));
        var n = Number(w);
        if (!isFinite(n) || n <= 0) n = W_DEF;
        return Math.round(Math.min(max, Math.max(W_MIN, n)));
      }

      function saveW(v) {
        try {
          window.localStorage.setItem(LS_W, String(v));
        } catch (e) {
          /* 存不上只影响下次宽度 */
        }
        if (!data || typeof data.set !== 'function') return;
        try {
          Promise.resolve(data.set(W_KEY, String(v))).catch(function () {});
        } catch (e) {
          /* 同上 */
        }
      }

      function applyW(w, save) {
        var v = clampW(w);
        treeEl.style.width = v + 'px';
        if (splitEl) splitEl.setAttribute('aria-valuenow', String(v));
        if (save) saveW(v);
        return v;
      }

      function curW() {
        var n = parseInt(treeEl.style.width, 10);
        if (isFinite(n) && n > 0) return n;
        var r = treeEl.getBoundingClientRect();
        return Math.round(r.width) || W_DEF;
      }

      /** 先读 localStorage；没有就等 plugin_kv（WebView2 缓存被清时靠它兜底） */
      function restoreW() {
        var raw = null;
        try {
          raw = window.localStorage.getItem(LS_W);
        } catch (e) {
          raw = null;
        }
        var n = parseInt(raw, 10);
        if (n > 0) {
          applyW(n, false);
          return;
        }
        applyW(W_DEF, false);
        if (!data || typeof data.get !== 'function') return;
        try {
          Promise.resolve(data.get(W_KEY))
            .then(function (v) {
              if (!alive) return;
              var m = parseInt(v, 10);
              if (m > 0) applyW(m, false);
            })
            .catch(function () {});
        } catch (e) {
          /* 没存过就保持默认 */
        }
      }

      var dragging = false;
      var dragX = 0;
      var dragW = 0;

      function splitDown(ev) {
        if (ev.button != null && ev.button !== 0) return;
        ev.preventDefault();
        dragging = true;
        dragX = ev.clientX;
        dragW = curW();
        root.classList.add('is-dragging');
        if (splitEl.classList) splitEl.classList.add('is-drag');
        /* 指针捕获不一定生效（WebView2 下偶尔收不到），所以移动/松手一律挂到 window 上 */
        window.addEventListener('pointermove', splitMove, true);
        window.addEventListener('pointerup', splitUp, true);
        window.addEventListener('pointercancel', splitUp, true);
      }

      function splitMove(ev) {
        if (!dragging) return;
        ev.preventDefault();
        applyW(dragW + (ev.clientX - dragX), false);
      }

      function splitUp(ev) {
        if (!dragging) return;
        dragging = false;
        root.classList.remove('is-dragging');
        if (splitEl.classList) splitEl.classList.remove('is-drag');
        window.removeEventListener('pointermove', splitMove, true);
        window.removeEventListener('pointerup', splitUp, true);
        window.removeEventListener('pointercancel', splitUp, true);
        applyW(curW(), true);
      }

      function splitKey(ev) {
        var step = ev.shiftKey ? 64 : 16;
        if (ev.key === 'ArrowLeft') {
          ev.preventDefault();
          applyW(curW() - step, true);
        } else if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          applyW(curW() + step, true);
        } else if (ev.key === 'Home' || ev.key === 'Enter') {
          ev.preventDefault();
          applyW(W_DEF, true);
        }
      }

      function splitReset() {
        applyW(W_DEF, true);
      }

      /* --- 高度贴合宿主 .canvas，树与详情各自滚动 --- */
      var canvas = null;
      try {
        canvas = el.closest ? el.closest('.canvas') : null;
      } catch (e) {
        canvas = null;
      }
      function fit() {
        if (!canvas) return;
        var cs = window.getComputedStyle(canvas);
        var padH = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
        var h = canvas.clientHeight - padH;
        root.style.height = Math.max(380, Math.round(h)) + 'px';
        /* 窗口变窄时把左栏收回到可用范围（不写盘，避免把用户的宽度改掉） */
        applyW(curW(), false);
      }
      fit();
      window.addEventListener('resize', fit);
      restoreW();
      splitEl.addEventListener('pointerdown', splitDown);
      splitEl.addEventListener('keydown', splitKey);
      splitEl.addEventListener('dblclick', splitReset);

      /* --- 树 --- */
      function curFile() {
        if (!curId) return null;
        return files.filter(function (f) {
          return f.id === curId;
        })[0] || null;
      }

      function toggleFold(path) {
        if (!path) return;
        if (collapsed[path]) delete collapsed[path];
        else collapsed[path] = true;
        saveCollapsed();
        renderTree();
      }

      function startRename(path) {
        if (busy || !path) return;
        renaming = path;
        pendingDel = '';
        renderTree();
      }

      function cancelRename() {
        renaming = '';
        renderTree();
      }

      function fileHtml(f, depth) {
        var on = f.id === curId;
        var k = kindOf(f.ext);
        var pad = 10 + Math.max(0, depth) * 12;
        if (pendingDel === f.id) {
          return (
            '<div class="tpl-row is-del" style="padding-left:' + pad + 'px">' +
            '<span class="tpl-row-t">删除「' + esc(f.name) + '」？</span>' +
            '<span class="tpl-row-note">移入回收站，可手工找回</span>' +
            '<button type="button" class="tpl-row-btn is-danger" data-del-yes="' + esc(f.id) + '">删除</button>' +
            '<button type="button" class="tpl-row-btn" data-del-no="1">取消</button>' +
            '</div>'
          );
        }
        var editing = renaming === f.id;
        return (
          '<div class="tpl-row' + (on ? ' is-on' : '') + '" data-file="' + esc(f.id) + '"' +
          ' role="button" tabindex="0" aria-current="' + (on ? 'true' : 'false') + '"' +
          ' style="padding-left:' + pad + 'px" title="' + esc(f.rel) + '">' +
          '<span class="tpl-ext ' + k.cls + '" aria-hidden="true">' + esc(k.label) + '</span>' +
          (editing
            ? '<input type="text" class="tpl-in" data-renaming="' + esc(f.id) + '" value="' + esc(f.stem) +
              '" aria-label="模板名" />' +
              (f.ext ? '<span class="tpl-in-ext">.' + esc(f.ext) + '</span>' : '')
            : '<span class="tpl-row-n">' + esc(f.stem) + (f.ext ? '<i>.' + esc(f.ext) + '</i>' : '') + '</span>' +
              '<span class="tpl-row-m">' + esc(fmtSize(f.size)) + '</span>' +
              '<span class="tpl-row-act">' +
              '<button type="button" class="tpl-row-btn" data-reveal="' + esc(f.id) + '" title="在资源管理器中显示" aria-label="打开所在文件夹">↗</button>' +
              '<button type="button" class="tpl-row-btn" data-rename="' + esc(f.id) + '" title="重命名（改的是磁盘上的文件名）" aria-label="重命名">✎</button>' +
              '<button type="button" class="tpl-row-btn is-danger" data-del="' + esc(f.id) + '" title="删除（移入回收站）" aria-label="删除">✕</button>' +
              '</span>') +
          '</div>'
        );
      }

      function folderHtml(node) {
        var pad = 8 + Math.max(0, node.depth - 1) * 12;
        if (pendingDel === node.path) {
          return (
            '<div class="tpl-row is-del" style="padding-left:' + pad + 'px">' +
            '<span class="tpl-row-t">删除分类「' + esc(node.name) + '」？</span>' +
            '<span class="tpl-row-note">整个文件夹移入回收站</span>' +
            '<button type="button" class="tpl-row-btn is-danger" data-del-yes="' + esc(node.path) + '">删除</button>' +
            '<button type="button" class="tpl-row-btn" data-del-no="1">取消</button>' +
            '</div>'
          );
        }
        var closed = !!collapsed[node.path];
        return (
          '<div class="tpl-fold' + (closed ? ' is-closed' : '') + '" data-fold="' + esc(node.path) + '"' +
          ' role="button" tabindex="0" aria-expanded="' + (closed ? 'false' : 'true') + '"' +
          ' style="padding-left:' + pad + 'px" title="' + esc(node.path) + '">' +
          '<span class="tpl-fold-c" aria-hidden="true"></span>' +
          (renaming === node.path
            ? '<input type="text" class="tpl-in" data-renaming="' + esc(node.path) + '" value="' +
              esc(node.name) + '" aria-label="分类名" />'
            : '<span class="tpl-fold-n">' + esc(node.name) + '</span>' +
              '<span class="tpl-fold-k">' + node.total + '</span>' +
              '<span class="tpl-row-act">' +
              '<button type="button" class="tpl-row-btn" data-reveal="' + esc(node.path) + '" title="在资源管理器中打开这个分类" aria-label="打开这个分类">↗</button>' +
              '<button type="button" class="tpl-row-btn" data-rename="' + esc(node.path) + '" title="重命名分类（改的是磁盘上的文件夹名）" aria-label="重命名分类">✎</button>' +
              '<button type="button" class="tpl-row-btn is-danger" data-del="' + esc(node.path) + '" title="删除分类（移入回收站）" aria-label="删除分类">✕</button>' +
              '</span>') +
          '</div>'
        );
      }

      /** folders + files → 分类树；目录名就是分类名，空分类也照样列 */
      function buildTree() {
        var rootNode = { path: '', name: '', depth: 0, kids: {}, files: [], total: 0 };
        function ensure(path) {
          if (!path) return rootNode;
          var segs = String(path).split('/');
          var node = rootNode;
          var acc = '';
          for (var i = 0; i < segs.length; i++) {
            acc = acc ? acc + '/' + segs[i] : segs[i];
            if (!node.kids[segs[i]]) {
              node.kids[segs[i]] = { path: acc, name: segs[i], depth: i + 1, kids: {}, files: [], total: 0 };
            }
            node = node.kids[segs[i]];
          }
          return node;
        }
        folders.forEach(function (p) {
          if (p) ensure(p);
        });
        files.forEach(function (f) {
          ensure(f.folder).files.push(f);
        });
        (function sum(node) {
          var n = node.files.length;
          Object.keys(node.kids).forEach(function (k) {
            n += sum(node.kids[k]);
          });
          node.total = n;
          return n;
        })(rootNode);
        return rootNode;
      }

      function nodeHtml(node, isRoot) {
        var out = '';
        node.files.forEach(function (f) {
          out += fileHtml(f, node.depth);
        });
        Object.keys(node.kids)
          .sort(function (a, b) {
            return a.localeCompare(b, 'zh');
          })
          .forEach(function (k) {
            var kid = node.kids[k];
            out += folderHtml(kid);
            if (!collapsed[kid.path]) out += nodeHtml(kid, false);
          });
        return out;
      }

      function renderTree() {
        var q = query.trim().toLowerCase();
        var html = '';
        if (q) {
          var hits = files.filter(function (f) {
            return (f.name + ' ' + f.rel).toLowerCase().indexOf(q) >= 0;
          });
          html = hits.length
            ? '<div class="tpl-grp">搜索结果 ' + hits.length + '</div>' +
              hits
                .map(function (f) {
                  return fileHtml(f, 0);
                })
                .join('')
            : '<p class="tpl-tip">没有匹配的模板</p>';
        } else if (!files.length && !folders.length) {
          html = '<p class="tpl-tip">' + (exists ? '资料模板文件夹里还没有文件' : '还没有 资料模板 文件夹') + '</p>';
        } else {
          html = nodeHtml(buildTree(), true);
        }
        treeEl.innerHTML = html;

        var ren = renaming ? treeEl.querySelector('[data-renaming]') : null;
        if (ren) {
          ren.focus();
          ren.select();
          ren.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              commitRename(ren);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              cancelRename();
            }
          });
          ren.addEventListener('blur', function () {
            if (!ren.isConnected) return;
            if (renaming !== ren.getAttribute('data-renaming')) return;
            commitRename(ren);
          });
        }
      }

      function renderStat() {
        if (!files.length && !folders.length) {
          statEl.textContent = '';
          return;
        }
        statEl.innerHTML =
          '<span>共 ' + files.length + ' 个模板</span>' +
          (folders.length ? '<span>' + folders.length + ' 个分类</span>' : '') +
          (problems.length
            ? '<span class="tpl-warn" title="' + esc(problems.join('\n')) + '">' + problems.length + ' 个未列出</span>'
            : '');
      }

      /* --- 右栏：详情 / 空态 --- */
      function renderDetail() {
        var f = curFile();
        if (!f) {
          var hasAny = files.length || folders.length;
          detailEl.innerHTML =
            '<div class="tpl-card">' +
            '<p class="tpl-card-t">' + (hasAny ? '从左侧选一个模板' : '把模板放进这个文件夹') + '</p>' +
            '<p class="tpl-card-s">资料模板就是程序目录里的 <code>资料模板\\</code> 文件夹：' +
            '一个子文件夹 = 一个分类，里面放模板文件即可，软件只列名字、不读内容。</p>' +
            '<ol class="tpl-steps">' +
            '<li>点右上角「打开文件夹」，或直接复制下面这行路径；</li>' +
            '<li>按业务建子文件夹（如 检查记录 / 交底 / 方案），把模板放进去；</li>' +
            '<li>回到这里点「刷新」，分类与文件就出现在左边了。改名、删除都在左边行内完成。</li>' +
            '</ol>' +
            '<p class="tpl-path"><code>' + esc(dir) + '</code>' +
            '<button type="button" class="tpl-btn" data-act="folder">打开文件夹</button></p>' +
            '<p class="tpl-card-n">删除不是真删：文件（或整个分类）会被挪进同目录的回收站 <code>_回收站\\</code>，' +
            '要找回来就在资源管理器里把它拖回原位。以 <code>_</code> 或 <code>.</code> 开头的文件夹不会被列出。</p>' +
            '</div>';
          return;
        }
        var k = kindOf(f.ext);
        detailEl.innerHTML =
          '<div class="tpl-card">' +
          '<div class="tpl-hero"><span class="tpl-ext is-lg ' + k.cls + '">' + esc(k.label) + '</span>' +
          '<div class="tpl-hero-t"><p class="tpl-hero-n">' + esc(f.name) + '</p>' +
          '<p class="tpl-hero-s">' + esc(f.folder ? f.folder + ' / ' : '（根目录）') + '</p></div></div>' +
          '<dl class="tpl-kv">' +
          '<dt>分类</dt><dd>' + esc(f.folder || '根目录') + '</dd>' +
          '<dt>大小</dt><dd>' + esc(fmtSize(f.size)) + '</dd>' +
          '<dt>修改时间</dt><dd>' + esc(fmtTime(f.mtime) || '—') + '</dd>' +
          '<dt>文件类型</dt><dd>' + esc(f.ext ? '.' + f.ext : '无扩展名') + '</dd>' +
          '</dl>' +
          '<div class="tpl-card-acts">' +
          '<button type="button" class="tpl-btn is-primary" data-reveal="' + esc(f.id) + '">打开所在文件夹</button>' +
          '<button type="button" class="tpl-btn" data-rename="' + esc(f.id) + '">重命名</button>' +
          '<button type="button" class="tpl-btn is-danger" data-del="' + esc(f.id) + '">删除</button>' +
          '</div>' +
          '<p class="tpl-card-n">这里只列名字，不改文件内容。要用模板就打开所在文件夹，复制一份再改。</p>' +
          '</div>';
      }

      function render() {
        renderTree();
        renderStat();
        renderDetail();
      }

      /* --- 动作 --- */
      function commitRename(input) {
        if (busy || !input) return;
        var from = input.getAttribute('data-renaming') || '';
        if (!from) {
          cancelRename();
          return;
        }
        var val = String(input.value || '').trim();
        var cut = from.lastIndexOf('/');
        var parent = cut >= 0 ? from.slice(0, cut + 1) : '';
        var oldLast = from.slice(cut + 1);
        if (!val) {
          cancelRename();
          return;
        }
        // 文件：输入框里只有主名，扩展名单独挂着，提交时补回去（.docx 不能丢）
        var file = files.filter(function (f) {
          return f.id === from;
        })[0];
        var name = val;
        if (file && file.ext && !/\.[A-Za-z0-9]{1,6}$/.test(val)) name = val + '.' + file.ext;
        if (name === oldLast) {
          cancelRename();
          return;
        }
        if (typeof api.tplRename !== 'function') {
          toast('当前软件版本不支持改名，请更新 UrbanSafe');
          cancelRename();
          return;
        }
        busy = true;
        renaming = '';
        renderTree();
        Promise.resolve(api.tplRename(from, parent + name))
          .then(function (res) {
            var to = typeof res === 'string' && res ? res : parent + name;
            // 折起状态里的旧前缀跟着换，别让分类改名后突然全展开
            if (from !== to) {
              var next = {};
              Object.keys(collapsed).forEach(function (k) {
                if (!collapsed[k]) return;
                if (k === from) next[to] = true;
                else if (k.indexOf(from + '/') === 0) next[to + k.slice(from.length)] = true;
                else next[k] = true;
              });
              collapsed = next;
              saveCollapsed();
            }
            toast('已改名为「' + name + '」');
            return load(true);
          })
          .catch(function (e) {
            toast(e && e.message ? e.message : String(e));
            return load(true);
          })
          .then(function () {
            busy = false;
          });
      }

      function doDelete(path) {
        if (busy || !path) return;
        if (typeof api.tplDelete !== 'function') {
          toast('当前软件版本不支持删除，请更新 UrbanSafe');
          return;
        }
        busy = true;
        pendingDel = '';
        var wasCur = path === curId;
        Promise.resolve(api.tplDelete(path, stamp()))
          .then(function (res) {
            if (wasCur) curId = '';
            toast('已移入回收站' + (typeof res === 'string' && res ? '：' + res.replace('_回收站/', '') : ''));
            return load(false);
          })
          .catch(function (e) {
            toast(e && e.message ? e.message : String(e));
            render();
          })
          .then(function () {
            busy = false;
          });
      }

      function reveal(path) {
        if (!path) return;
        if (typeof api.tplReveal !== 'function') {
          toast('当前软件版本不支持定位文件，请更新 UrbanSafe');
          return;
        }
        try {
          Promise.resolve(api.tplReveal(path)).catch(function (e) {
            toast(e && e.message ? e.message : String(e));
          });
        } catch (e) {
          toast(e && e.message ? e.message : String(e));
        }
      }

      function openFolder() {
        if (typeof api.tplOpenDir !== 'function') {
          toast('当前软件版本没有资料模板接口，请更新 UrbanSafe');
          return;
        }
        try {
          Promise.resolve(api.tplOpenDir())
            .then(function () {
              // 目录可能是刚建出来的，顺手扫一遍让空态换成真清单
              return load(true);
            })
            .catch(function (e) {
              toast(e && e.message ? e.message : String(e));
            });
        } catch (e) {
          toast(e && e.message ? e.message : String(e));
        }
      }

      /* --- 扫描 --- */
      function applyScan(res) {
        files = (res && res.files) || [];
        folders = (res && res.folders) || [];
        dir = (res && res.dir) || '资料模板';
        exists = !!(res && res.exists);
        problems = ((res && res.problems) || []).map(function (p) {
          return (p.file || '') + '：' + (p.message || '');
        });
        if (curId && !curFile()) curId = '';
        render();
      }

      function load(keepCurrent) {
        if (!keepCurrent) {
          curId = '';
          pendingDel = '';
        }
        if (typeof api.tplScan !== 'function') {
          treeEl.innerHTML = '';
          detailEl.innerHTML =
            '<div class="tpl-card"><p class="tpl-card-t">当前宿主版本没有资料模板接口</p>' +
            '<p class="tpl-card-s">需要 UrbanSafe 更新到带 tpl_scan 的版本。</p></div>';
          return Promise.resolve();
        }
        return Promise.resolve(api.tplScan())
          .then(function (res) {
            if (!alive) return;
            applyScan(res || {});
          })
          .catch(function (e) {
            if (!alive) return;
            treeEl.innerHTML = '';
            statEl.textContent = '';
            detailEl.innerHTML =
              '<div class="tpl-card"><p class="tpl-card-t">读取资料模板失败</p><p class="tpl-card-s">' +
              esc(e && e.message ? e.message : String(e)) +
              '</p></div>';
          });
      }

      /* --- 事件（全部委托在插件根节点上） --- */
      function rowOf(t, attr) {
        return t && t.closest ? t.closest('[' + attr + ']') : null;
      }

      function onClick(ev) {
        var t = ev.target;

        var yes = rowOf(t, 'data-del-yes');
        if (yes) {
          ev.stopPropagation();
          doDelete(yes.getAttribute('data-del-yes'));
          return;
        }
        var no = rowOf(t, 'data-del-no');
        if (no) {
          ev.stopPropagation();
          pendingDel = '';
          renderTree();
          return;
        }
        var del = rowOf(t, 'data-del');
        if (del) {
          ev.stopPropagation();
          pendingDel = del.getAttribute('data-del');
          renaming = '';
          renderTree();
          return;
        }
        var ren = rowOf(t, 'data-rename');
        if (ren) {
          ev.stopPropagation();
          startRename(ren.getAttribute('data-rename'));
          return;
        }
        var rev = rowOf(t, 'data-reveal');
        if (rev) {
          ev.stopPropagation();
          reveal(rev.getAttribute('data-reveal'));
          return;
        }
        if (t.hasAttribute && t.hasAttribute('data-renaming')) return;

        var act = rowOf(t, 'data-act');
        if (act) {
          var name = act.getAttribute('data-act');
          if (name === 'reload') load(true);
          else if (name === 'folder') openFolder();
          return;
        }

        var fold = rowOf(t, 'data-fold');
        if (fold) {
          toggleFold(fold.getAttribute('data-fold'));
          return;
        }
        var file = rowOf(t, 'data-file');
        if (file) {
          curId = file.getAttribute('data-file');
          pendingDel = '';
          renderTree();
          renderDetail();
        }
      }

      function onKey(ev) {
        var t = ev.target;
        if (!t || t.tagName === 'INPUT') return;
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        var fold = rowOf(t, 'data-fold');
        if (fold && fold === t) {
          ev.preventDefault();
          toggleFold(fold.getAttribute('data-fold'));
          return;
        }
        var file = rowOf(t, 'data-file');
        if (file && file === t) {
          ev.preventDefault();
          curId = file.getAttribute('data-file');
          renderTree();
          renderDetail();
        }
      }

      qEl.addEventListener('input', function () {
        query = qEl.value || '';
        renderTree();
      });

      root.addEventListener('click', onClick);
      root.addEventListener('keydown', onKey);

      load(false);

      return function () {
        alive = false;
        window.clearTimeout(toastTimer);
        window.removeEventListener('resize', fit);
        window.removeEventListener('pointermove', splitMove, true);
        window.removeEventListener('pointerup', splitUp, true);
        window.removeEventListener('pointercancel', splitUp, true);
        splitEl.removeEventListener('pointerdown', splitDown);
        splitEl.removeEventListener('keydown', splitKey);
        splitEl.removeEventListener('dblclick', splitReset);
        root.removeEventListener('click', onClick);
        root.removeEventListener('keydown', onKey);
      };
    },
  });
})();
