/* 知识合集 —— UrbanSafe 插件：把程序目录 knowledge\ 下的 markdown 当资料架读
 *
 * 定位：**正文只读，目录可整理**。文档放在程序目录 `knowledge\` 里（或 `data\knowledge\`），
 * 重开软件就在导航「工作台 → 知识合集」里看到。左栏按 knowledge 的**文件夹**分组成分类
 * （分类名就是磁盘上的文件夹名），可以折叠；改分类名 = 由宿主真改磁盘文件夹名
 * （插件自己碰不到文件系统，改名走宿主命令 `kb_rename_folder`）。
 * 文档正文仍然不提供编辑、保存，复制靠选中文字或「复制全文」。
 *
 * 数据来自宿主命令 `kb_scan`（urbsafe-core/src/kb.rs）：插件拿不到文件系统，
 * 由宿主扫目录、把正文一次性交过来。所以这里不需要、也不允许自己拼路径读盘。
 *
 * markdown 渲染是本文件里一段手写的轻量解析（标题 / 段落 / 列表 / 表格 / 引用 /
 * 代码块 / 行内样式），先用 esc() 转义再插标签，链接只放行 http(s) 与 mailto，
 * 不执行任何 md 里的 HTML。
 */
(function () {
  'use strict';

  var ID = 'kb-docs';
  var LAST_KEY = 'last';
  /* 上次读到哪：localStorage 同步、即时可用，是主；plugin_kv 再存一份备着 */
  var LS_KEY = 'kb-docs:last';
  /* 折起了哪些分类（文件夹路径数组）：同样 localStorage 主、plugin_kv 备 */
  var FOLD_KEY = 'collapsed';
  var LS_FOLD = 'kb-docs:collapsed';
  var CHECK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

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
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10 * 1024 ? 1 : 0) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  function copyText(text) {
    var t = String(text == null ? '' : text);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(t).catch(function () {
        return legacyCopy(t);
      });
    }
    return Promise.resolve(legacyCopy(t));
  }

  function legacyCopy(t) {
    var ta = document.createElement('textarea');
    ta.value = t;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch (e) {
      /* 复制失败就算了，用户还能手动选中 */
    }
    document.body.removeChild(ta);
  }

  /* ============================ 行内 markdown ============================ */

  /** 行内样式：先转义、再插标签；行内代码用占位符保护，最后回填 */
  function inline(src) {
    var codes = [];
    var s = String(src == null ? '' : src).replace(/`([^`\n]+)`/g, function (_, c) {
      codes.push(c);
      return '\u0001' + (codes.length - 1) + '\u0001';
    });
    s = esc(s);

    // 行内 HTML 已全部转义；图片不内嵌（插件协议读不到 knowledge 里的图片），显示占位
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, function (_, alt, url) {
      return '<span class="kb-img" title="' + url + '">［图：' + (alt || url) + '］</span>';
    });
    // 链接：http(s) / mailto 走系统浏览器（点击在 onClick 里拦，见 openLink），
    // `#锚点` 在本文内跳转；其余当普通文字（避免点出协议错误页）
    s = s.replace(/\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, function (_, text, href) {
      if (/^(https?:|mailto:)/i.test(href)) {
        return (
          '<a class="kb-link" href="' + href + '">' + (text || href) + '</a>'
        );
      }
      if (href.charAt(0) === '#') {
        return '<a class="kb-link is-anchor" href="' + href + '">' + (text || href) + '</a>';
      }
      return '<span class="kb-link-off" title="' + href + '">' + (text || href) + '</span>';
    });
    // <https://…> 形式的裸链接
    s = s.replace(/&lt;(https?:[^\s&]+)&gt;/g, function (_, url) {
      return '<a class="kb-link" href="' + url + '">' + url + '</a>';
    });

    // 文档里手写的常见 HTML（从 Word / 网页粘过来常带 <font color>、<span style>）：
    // 按白名单还原成真标签，让颜色、加粗直接看出效果，而不是满屏尖括号
    s = restoreHtml(s);

    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    s = s.replace(/==([^=\n]+)==/g, '<mark>$1</mark>');

    s = s.replace(/\u0001(\d+)\u0001/g, function (_, i) {
      var c = codes[+i];
      return c == null ? '' : '<code class="kb-ic">' + esc(c) + '</code>';
    });
    return s;
  }

  /* ============================ 行内 HTML 白名单 ============================ */

  /* 只认这些标签；其余（script/style/iframe/table…）继续按文字显示，不执行 */
  var INLINE_TAGS = {
    b: 'strong', strong: 'strong', i: 'em', em: 'em', u: 'u', s: 'del', del: 'del',
    strike: 'del', mark: 'mark', small: 'small', big: 'big', sub: 'sub', sup: 'sup',
    code: 'code', span: 'span', font: 'span', br: 'br',
  };

  /* style 只放行颜色与文字样式，值里出现 url()/expression/javascript 一律丢掉 */
  function cleanStyle(raw) {
    var out = [];
    String(raw || '').split(';').forEach(function (part) {
      var m = /^\s*(color|background-color|background|font-weight|font-style|font-size|text-decoration|text-decoration-line)\s*:\s*(.+?)\s*$/i.exec(part);
      if (!m) return;
      var prop = m[1].toLowerCase();
      var val = m[2];
      if (!/^[#\w\s(),.%\-'+]*$/.test(val)) return;
      if (/url|expression|javascript|@import/i.test(val)) return;
      if (prop === 'font-size' && !/^\d{1,2}(\.\d{1,2})?(px|em|rem|%)$/.test(val)) return;
      out.push(prop + ':' + val);
    });
    return out.join(';');
  }

  /** 把已转义的 `&lt;b&gt;`、`&lt;font color=red&gt;` 之类还原成安全标签 */
  function restoreHtml(escaped) {
    // 原文里的裸 HTML 锚点（如 <a id="p1"></a>）只当定位点，别把源码露给读者
    var out = escaped.replace(
      /&lt;a\b((?:[^&]|&quot;|&#39;|&amp;)*?)&gt;([\s\S]*?)&lt;\/a&gt;/g,
      function (all, attrs, body) {
        var idm = /(?:id|name)\s*=\s*(?:&quot;([^&]*?)&quot;|&#39;([^&]*?)&#39;)/.exec(attrs);
        var id = idm ? (idm[1] != null ? idm[1] : idm[2]) : '';
        var keep = body.replace(/&lt;\/?[^&]*?&gt;/g, '');
        return (id ? '<span id="' + id.replace(/["'<>&]/g, '') + '"></span>' : '') + keep;
      }
    );
    // 没闭合的裸 a 标签直接抹掉
    out = out.replace(/&lt;\/?a\b(?:[^&]|&quot;|&#39;|&amp;)*?&gt;/g, '');
    return out.replace(
      /&lt;(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^&]|&quot;|&#39;|&amp;)*?)(\/?)&gt;/g,
      function (all, close, rawName, rawAttrs, selfClose) {
        var name = rawName.toLowerCase();
        var tag = INLINE_TAGS[name];
        if (!tag) return all;
        if (tag === 'br') return '<br>';
        if (close) return '</' + tag + '>';
        if (selfClose) return '';
        // 属性：只取 style / color / face→忽略 / size→忽略
        var style = '';
        var attrRe = /([a-zA-Z-]+)\s*=\s*(?:&quot;([^&]*?)&quot;|&#39;([^&]*?)&#39;|([^\s&]+))/g;
        var m;
        while ((m = attrRe.exec(rawAttrs))) {
          var key = m[1].toLowerCase();
          var val = m[2] != null ? m[2] : m[3] != null ? m[3] : m[4] || '';
          if (key === 'style') style += (style ? ';' : '') + val;
          else if (key === 'color' && name === 'font') style += (style ? ';' : '') + 'color:' + val;
        }
        var safe = cleanStyle(style);
        // 内联颜色存成变量，深色主题下统一提亮，不然原文的深色标注会糊在深背景里
        var tint = '';
        var cm = /(?:^|;)\s*color:\s*([^;]+)/i.exec(safe);
        if (cm) {
          var cv = cm[1].trim();
          if (/^[#\w(),.%\s-]+$/.test(cv)) tint = '--kb-c:' + cv + ';';
          safe = safe.replace(/(?:^|;)\s*color:\s*[^;]+/i, '').replace(/^;+/, '');
        }
        return '<' + tag + (tint || safe ? ' style="' + tint + safe + '"' : '') + '>';
      }
    );
  }

  /* ============================ 块级 markdown ============================ */

  function indentOf(line) {
    var m = /^[ \t]*/.exec(line);
    return m ? m[0].replace(/\t/g, '    ').length : 0;
  }

  function isListLine(line) {
    return /^[ \t]*([-*+]|\d+\.)[ \t]+\S/.test(line);
  }

  function joinLines(buf) {
    var out = '';
    for (var i = 0; i < buf.length; i++) {
      var l = buf[i].trim();
      if (!out) {
        out = l;
        continue;
      }
      var prev = out.charAt(out.length - 1);
      var next = l.charAt(0);
      // 中文之间不插空格，英文单词之间插一个
      out += CHECK.test(prev) || CHECK.test(next) ? l : ' ' + l;
    }
    return out;
  }

  function splitRow(line) {
    var s = line.trim();
    if (s.charAt(0) === '|') s = s.slice(1);
    if (s.charAt(s.length - 1) === '|') s = s.slice(0, -1);
    return s.split('|').map(function (c) {
      return c.trim();
    });
  }

  function tableAlign(line) {
    var cells = splitRow(line);
    var out = [];
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i].replace(/\s/g, '');
      if (!/^:?-{2,}:?$/.test(c)) return null;
      if (/^:-+:$/.test(c)) out.push('center');
      else if (/^-+:$/.test(c)) out.push('right');
      else out.push('');
    }
    return out;
  }

  /** 一个列表块：同层项 + 更深缩进递归成子列表 */
  function parseList(lines, start, indent) {
    var ordered = /^[ \t]*\d+\./.test(lines[start]);
    var items = [];
    var i = start;
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) {
        // 空行：后面还是同层列表就继续，否则这一块结束
        if (i + 1 < lines.length && isListLine(lines[i + 1]) && indentOf(lines[i + 1]) >= indent) {
          i += 1;
          continue;
        }
        break;
      }
      if (!isListLine(line)) break;
      var ind = indentOf(line);
      if (ind < indent) break;
      if (ind > indent) {
        var sub = parseList(lines, i, ind);
        if (items.length) items[items.length - 1].children += sub.html;
        i = sub.next;
        continue;
      }
      var m = /^[ \t]*([-*+]|\d+\.)[ \t]+([\s\S]*)$/.exec(line);
      // 同层换了记号（- 与 1. 混用）就结束这一块，另起一个列表
      if (m && /\d+\./.test(m[1]) !== ordered) break;
      var body = m ? m[2] : '';
      var checked = null;
      var tm = /^\[([ xX])\][ \t]+([\s\S]*)$/.exec(body);
      if (tm) {
        checked = tm[1].toLowerCase() === 'x';
        body = tm[2];
      }
      // 紧跟着的、缩进更深的普通行算这一项的续行
      var extra = [];
      var j = i + 1;
      while (
        j < lines.length &&
        lines[j].trim() &&
        !isListLine(lines[j]) &&
        indentOf(lines[j]) > ind
      ) {
        extra.push(lines[j].trim());
        j += 1;
      }
      items.push({
        text: extra.length ? body + (CHECK.test(body.charAt(body.length - 1)) ? '' : ' ') + extra.join(' ') : body,
        checked: checked,
        children: '',
      });
      i = j;
    }
    var tag = ordered ? 'ol' : 'ul';
    var html = '<' + tag + ' class="kb-list">';
    items.forEach(function (it) {
      var cls = '';
      var box = '';
      if (it.checked !== null) {
        cls = ' class="kb-task' + (it.checked ? ' is-done' : '') + '"';
        box = '<span class="kb-check" aria-hidden="true">' + (it.checked ? '✓' : '') + '</span>';
      }
      html += '<li' + cls + '>' + box + inline(it.text) + it.children + '</li>';
    });
    return { html: html + '</' + tag + '>', next: i };
  }

  function renderTable(header, align, rows) {
    var h = '<div class="kb-tw"><table class="kb-table"><thead><tr>';
    header.forEach(function (c, k) {
      h += '<th' + (align[k] ? ' style="text-align:' + align[k] + '"' : '') + '>' + inline(c) + '</th>';
    });
    h += '</tr></thead><tbody>';
    rows.forEach(function (r) {
      h += '<tr>';
      for (var k = 0; k < header.length; k++) {
        h += '<td' + (align[k] ? ' style="text-align:' + align[k] + '"' : '') + '>' + inline(r[k] || '') + '</td>';
      }
      h += '</tr>';
    });
    return h + '</tbody></table></div>';
  }

  /**
   * 渲染整篇 markdown。返回 HTML 字符串。
   * 除上面那几个块级结构，其余一律按段落合并——知识文档里最常见的就是长段中文，
   * 逐行 hard break 会把排版打碎。
   */
  function renderMd(src) {
    var lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    var para = [];
    var hid = 0;
    var i = 0;
    var toc = [];

    function flushPara() {
      if (!para.length) return;
      var text = joinLines(para);
      para = [];
      if (text.trim()) out.push('<p>' + inline(text) + '</p>');
    }

    while (i < lines.length) {
      var line = lines[i];
      var trimmed = line.trim();

      // 代码围栏
      var fence = /^[ \t]*(```+|~~~+)[ \t]*([\w+#.-]*)[ \t]*$/.exec(line);
      if (fence) {
        flushPara();
        var mark = fence[1].charAt(0);
        var lang = fence[2] || '';
        var buf = [];
        i += 1;
        while (i < lines.length && !new RegExp('^[ \\t]*' + mark + '{3,}[ \\t]*$').test(lines[i])) {
          buf.push(lines[i]);
          i += 1;
        }
        i += 1; // 跳过收尾围栏（没有收尾就到文末）
        out.push(
          '<div class="kb-code"><div class="kb-code-head"><span>' +
            esc(lang || 'text') +
            '</span><button type="button" class="kb-code-copy" data-copy-code>复制</button></div>' +
            '<pre><code>' +
            esc(buf.join('\n')) +
            '</code></pre></div>'
        );
        continue;
      }

      // 空行
      if (!trimmed) {
        flushPara();
        i += 1;
        continue;
      }

      // 标题
      var h = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(trimmed);
      if (h) {
        flushPara();
        hid += 1;
        var lv = h[1].length;
        var htxt = h[2];
        toc.push({ lv: lv, text: htxt, id: 'kb-h-' + hid });
        out.push('<h' + lv + ' id="kb-h-' + hid + '">' + inline(htxt) + '</h' + lv + '>');
        i += 1;
        continue;
      }

      // 分隔线
      if (/^([-*_])([ \t]*\1){2,}[ \t]*$/.test(trimmed)) {
        flushPara();
        out.push('<hr class="kb-hr">');
        i += 1;
        continue;
      }

      // 表格：表头行 + 分隔行
      if (trimmed.indexOf('|') >= 0 && i + 1 < lines.length) {
        var align = tableAlign(lines[i + 1]);
        if (align && trimmed.charAt(0) === '|') {
          flushPara();
          var header = splitRow(trimmed);
          var rows = [];
          i += 2;
          while (i < lines.length && lines[i].trim().charAt(0) === '|') {
            rows.push(splitRow(lines[i]));
            i += 1;
          }
          out.push(renderTable(header, align, rows));
          continue;
        }
      }

      // 引用块
      if (/^[ \t]*>/.test(line)) {
        flushPara();
        var qbuf = [];
        while (i < lines.length && /^[ \t]*>/.test(lines[i])) {
          qbuf.push(lines[i].replace(/^[ \t]*>[ \t]?/, ''));
          i += 1;
        }
        out.push('<blockquote class="kb-quote">' + renderMd(qbuf.join('\n')).html + '</blockquote>');
        continue;
      }

      // 列表
      if (isListLine(line)) {
        flushPara();
        var list = parseList(lines, i, indentOf(line));
        out.push(list.html);
        i = list.next;
        continue;
      }

      // 普通段落行
      para.push(line);
      i += 1;
    }
    flushPara();
    return { html: out.join('\n'), toc: toc };
  }

  /* ============================ 界面 ============================ */

  UrbanSafePlugins.register({
    id: ID,
    render: function (el, ctx) {
      var api = (ctx && ctx.api) || {};
      var data = (ctx && ctx.data) || null;

      var root = document.createElement('div');
      root.className = 'kb';
      root.innerHTML =
        '<aside class="kb-side">' +
        '  <div class="kb-find">' +
        '    <input type="search" class="kb-q" data-q placeholder="搜索文档或正文" aria-label="搜索文档或正文" />' +
        '  </div>' +
        '  <div class="kb-tree" data-tree></div>' +
        '  <div class="kb-side-foot" data-foot></div>' +
        '</aside>' +
        '<section class="kb-main">' +
        '  <div class="kb-bar">' +
        '    <div class="kb-meta" data-meta></div>' +
        '    <div class="kb-acts">' +
        '      <button type="button" class="kb-btn" data-act="toc" disabled>目录</button>' +
        '      <button type="button" class="kb-btn" data-act="copy" disabled>复制全文</button>' +
        '      <button type="button" class="kb-btn" data-act="reload" title="重新扫描 knowledge 文件夹">刷新</button>' +
        '      <button type="button" class="kb-btn" data-act="folder" title="在资源管理器里打开 knowledge 文件夹">打开文件夹</button>' +
        '    </div>' +
        '  </div>' +
        '  <div class="kb-body">' +
        '    <div class="kb-read" data-read></div>' +
        '    <aside class="kb-toc" data-toc hidden aria-label="文档目录"></aside>' +
        '  </div>' +
        '</section>' +
        '<div class="kb-toast" data-toast hidden role="status" aria-live="polite"></div>';
      el.appendChild(root);

      var qEl = root.querySelector('[data-q]');
      var treeEl = root.querySelector('[data-tree]');
      var footEl = root.querySelector('[data-foot]');
      var metaEl = root.querySelector('[data-meta]');
      var readEl = root.querySelector('[data-read]');
      var copyBtn = root.querySelector('[data-act="copy"]');
      var tocBtn = root.querySelector('[data-act="toc"]');
      var tocEl = root.querySelector('[data-toc]');

      var docs = [];
      var folders = [];
      var dir = '';
      var cur = null;
      var query = '';
      var lastId = '';
      /* 折起的分类（文件夹相对路径 → true）；默认全展开 */
      var collapsed = readCollapsed();
      /* 正在改名的分类路径（空串 = 没有在改名） */
      var renaming = '';
      /* 改名请求在路上：挡住回车/失焦/重复点击带来的第二次提交 */
      var renameBusy = false;
      try {
        lastId = window.localStorage.getItem(LS_KEY) || '';
      } catch (e) {
        lastId = '';
      }
      var alive = true;

      /* --- 折起状态：localStorage 主存，plugin_kv 备份（换机器/清缓存后能接上） --- */
      function readCollapsed() {
        var out = {};
        try {
          var raw = window.localStorage.getItem(LS_FOLD) || '';
          JSON.parse(raw || '[]').forEach(function (p) {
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

      /** 一条轻提示：改名失败、权限没开都靠它说清楚，不弹系统对话框 */
      var toastTimer = 0;
      function toast(msg) {
        var box = root.querySelector('[data-toast]');
        if (!box) return;
        box.textContent = msg;
        box.hidden = false;
        window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(function () {
          box.hidden = true;
        }, 3200);
      }

      /** 记下「上次读到哪」：localStorage 主存，plugin_kv 备份 */
      function saveLast(id) {
        lastId = id;
        try {
          window.localStorage.setItem(LS_KEY, id);
        } catch (e) {
          /* 存不上不影响阅读 */
        }
        if (!data || typeof data.set !== 'function') return;
        try {
          Promise.resolve(data.set(LAST_KEY, id)).catch(function () {});
        } catch (e) {
          /* 同上 */
        }
      }

      /* --- 高度贴合 .canvas 的可视区，让左右两栏各自滚动 --- */
      var canvas = null;
      try {
        canvas = el.closest ? el.closest('.canvas') : null;
      } catch (e) {
        canvas = null;
      }
      function fit() {
        if (!canvas) return;
        var cs = window.getComputedStyle(canvas);
        var pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
        var h = canvas.clientHeight - pad;
        root.style.height = Math.max(360, Math.round(h)) + 'px';
      }
      fit();
      window.addEventListener('resize', fit);

      /* --- 左栏：折叠与改名 --- */

      function toggleFold(path) {
        if (!path) return;
        if (collapsed[path]) delete collapsed[path];
        else collapsed[path] = true;
        saveCollapsed();
        renderTree();
      }

      function startRename(path) {
        if (renameBusy || !path) return;
        renaming = path;
        renderTree();
      }

      function cancelRename() {
        renaming = '';
        renderTree();
      }

      /**
       * 提交改名：真改磁盘文件夹名的是宿主（`kb_rename_folder`），插件只把新旧名字递过去。
       * 只改最后一段（同一父目录），所以改完文档的相对路径前缀变化是确定的，
       * 顺手把「上次读到哪」和折起状态里的旧前缀换成新的，别让阅读位置错位。
       */
      function commitRename(input) {
        // 同一次改名只发一次请求：回车、失焦、重复点击都可能同时触发
        if (renameBusy) return;
        var from = input.getAttribute('data-renaming') || '';
        var val = String(input.value || '').trim();
        var cut = from.lastIndexOf('/');
        var parent = cut >= 0 ? from.slice(0, cut + 1) : '';
        var to = parent + val;
        if (!from) {
          cancelRename();
          return;
        }
        if (!val || val === from.slice(cut + 1)) {
          cancelRename();
          return;
        }
        if (typeof api.kbRenameFolder !== 'function') {
          toast('当前软件版本不支持改分类名，请更新 UrbanSafe');
          return;
        }
        renameBusy = true;
        renaming = '';
        renderTree();
        treeEl.classList.add('is-busy');
        Promise.resolve(api.kbRenameFolder(from, to))
          .then(function (res) {
            remapPath(from, typeof res === 'string' && res ? res : to);
            toast('已改名为「' + val + '」');
          })
          .catch(function (e) {
            toast(e && e.message ? e.message : String(e));
          })
          .then(function () {
            renameBusy = false;
            treeEl.classList.remove('is-busy');
            if (alive) load(false);
          });
      }

      /** 改名后把旧前缀换成新的：记住的文档、折起分类都跟着走 */
      function remapPath(from, to) {
        function f(p) {
          if (!p) return p;
          if (p === from) return to;
          if (p.indexOf(from + '/') === 0) return to + p.slice(from.length);
          return p;
        }
        cur = null;
        lastId = f(lastId);
        saveLast(lastId);
        var next = {};
        Object.keys(collapsed).forEach(function (k) {
          if (collapsed[k]) next[f(k)] = true;
        });
        collapsed = next;
        saveCollapsed();
      }

      /* --- 左栏：目录 --- */
      function itemHtml(d, extra, depth) {
        var on = cur && cur.id === d.id;
        var pad = 10 + Math.max(0, Number(depth) || 0) * 12;
        return (
          '<button type="button" class="kb-item' + (on ? ' is-on' : '') +
          '" data-doc="' + esc(d.id) + '"' + (on ? ' aria-current="true"' : '') +
          ' style="padding-left:' + pad + 'px"' +
          ' title="' + esc(d.rel) + '">' +
          '<span class="kb-item-n">' + esc(d.name) + '</span>' +
          (extra || '<span class="kb-item-m">' + esc(fmtTime(d.mtime) || fmtSize(d.size)) + '</span>') +
          '</button>'
        );
      }

      /** 命中处的上下文：前后各留十几个字，去换行，命中词包 <mark> */
      function snippet(d, at, q) {
        var raw = d.text;
        var start = Math.max(0, at - 18);
        var end = Math.min(raw.length, at + q.length + 34);
        var head = (start > 0 ? '…' : '') + esc(raw.slice(start, at).replace(/\s+/g, ' '));
        var hit = esc(raw.slice(at, at + q.length));
        var tail = esc(raw.slice(at + q.length, end).replace(/\s+/g, ' ')) + (end < raw.length ? '…' : '');
        // 正文里的 markdown 记号在片段里没意义，先去掉再拼高亮
        var clean = function (s) {
          return s.replace(/^[#>\-*+\s|]+/, '').replace(/\*\*|__|~~/g, '');
        };
        return clean(head) + '<mark>' + hit + '</mark>' + clean(tail);
      }

      function renderTree() {
        var q = query.trim().toLowerCase();
        var hitName = [];
        var hitText = [];
        if (!q) {
          docs.forEach(function (d) {
            hitName.push(d);
          });
        } else {
          docs.forEach(function (d) {
            if (d.__name.indexOf(q) >= 0) {
              hitName.push(d);
              return;
            }
            var at = d.__text.indexOf(q);
            if (at >= 0) hitText.push({ d: d, at: at });
          });
        }

        if (!hitName.length && !hitText.length && !folders.length) {
          treeEl.innerHTML = '<p class="kb-tip">' + (docs.length ? '没有匹配的内容' : '暂无文档') + '</p>';
          return;
        }

        var html = '';
        // 没搜索时按文件夹树分组；搜索时先列文件名命中，再列正文命中（不折叠、不显示分类）
        if (!q) {
          var rootNode = buildTree();
          html = nodeHtml(rootNode, true);
          if (!html) html = '<p class="kb-tip">暂无文档</p>';
        } else {
          if (hitName.length) {
            html += '<div class="kb-grp">文档 ' + hitName.length + '</div>';
            hitName.forEach(function (d) {
              html += itemHtml(d);
            });
          }
          if (hitText.length) {
            html += '<div class="kb-grp">内容 ' + hitText.length + '</div>';
            hitText.forEach(function (h) {
              html += itemHtml(h.d, '<span class="kb-frag">' + snippet(h.d, h.at, q) + '</span>');
            });
          }
        }
        treeEl.innerHTML = html;
        // 正在改名的分类：把输入框挂上去、全选原名，回车或失焦提交，Esc 还原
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
          // 失焦也要提交（和台账行内改名同规矩），但取消/提交之后输入框会被换掉，
          // 那时 renaming 已经不是它了，不能再提交一次
          ren.addEventListener('blur', function () {
            if (!ren.isConnected) return;
            if (renaming !== ren.getAttribute('data-renaming')) return;
            commitRename(ren);
          });
        }
      }

      /** knowledge 的文件夹树：目录名就是分类名，只带自己名下的文档 */
      function buildTree() {
        var rootNode = { path: '', name: '', depth: 0, kids: {}, docs: [], total: 0 };
        function ensure(path) {
          if (!path) return rootNode;
          var segs = String(path).split('/');
          var node = rootNode;
          var acc = '';
          for (var i = 0; i < segs.length; i++) {
            acc = acc ? acc + '/' + segs[i] : segs[i];
            if (!node.kids[segs[i]]) {
              node.kids[segs[i]] = { path: acc, name: segs[i], depth: i + 1, kids: {}, docs: [], total: 0 };
            }
            node = node.kids[segs[i]];
          }
          return node;
        }
        folders.forEach(function (p) {
          if (p) ensure(p);
        });
        docs.forEach(function (d) {
          ensure(d.folder).docs.push(d);
        });
        (function sum(node) {
          var n = node.docs.length;
          Object.keys(node.kids).forEach(function (k) {
            n += sum(node.kids[k]);
          });
          node.total = n;
          return n;
        })(rootNode);
        return rootNode;
      }

      /** 一层节点：先自己的文档（分类折叠时一起藏起来），再子分类 */
      function nodeHtml(node, isRoot) {
        var out = '';
        var closed = !isRoot && !!collapsed[node.path];
        node.docs.forEach(function (d) {
          out += itemHtml(d, null, node.depth);
        });
        Object.keys(node.kids)
          .sort(function (a, b) {
            return a.localeCompare(b, 'zh');
          })
          .forEach(function (k) {
            var kid = node.kids[k];
            var pad = 8 + Math.max(0, kid.depth - 1) * 12;
            out +=
              '<div class="kb-fold' + (collapsed[kid.path] ? ' is-closed' : '') +
              '" data-fold="' + esc(kid.path) + '" role="button" tabindex="0"' +
              ' aria-expanded="' + (collapsed[kid.path] ? 'false' : 'true') + '"' +
              ' style="padding-left:' + pad + 'px" title="' + esc(kid.path) + '">' +
              '<span class="kb-fold-c" aria-hidden="true"></span>' +
              (renaming === kid.path
                ? '<input type="text" class="kb-fold-in" data-renaming="' + esc(kid.path) + '" value="' + esc(kid.name) + '" aria-label="分类名" />'
                : '<span class="kb-fold-n">' + esc(kid.name) + '</span>' +
                  '<span class="kb-fold-k">' + kid.total + '</span>' +
                  '<button type="button" class="kb-fold-ed" data-rename="' + esc(kid.path) + '"' +
                  ' title="重命名分类（改的是 knowledge 里这个文件夹的名字）" aria-label="重命名分类">✎</button>') +
              '</div>';
            // 折起的分类连同它下面的文档、子分类一起藏起来（判断的是子节点自己的状态）
            if (!collapsed[kid.path]) out += nodeHtml(kid, false);          });
        return out;
      }

      function renderFoot() {
        if (!docs.length) {
          footEl.innerHTML = '';
          return;
        }
        var probs = (root.__problems || []).length;
        footEl.innerHTML =
          '<span>共 ' + docs.length + ' 篇</span>' +
          (folders.length ? '<span>' + folders.length + ' 个分类</span>' : '') +
          (probs ? '<span class="kb-warn" title="' + esc(root.__problems.join('\n')) + '">' + probs + ' 篇未加载</span>' : '');
      }

      /* --- 文档内目录（大纲） --- */
      function renderToc(toc) {
        tocEl.__toc = toc || [];
        tocBtn.disabled = !tocEl.__toc.length;
        tocEl.innerHTML = tocEl.__toc
          .map(function (t) {
            var pad = 10 + Math.max(0, t.lv - 1) * 12;
            return (
              '<button type="button" class="kb-toc-i" data-goto="' + t.id + '"' +
              ' style="padding-left:' + pad + 'px">' + esc(t.text) + '</button>'
            );
          })
          .join('');
      }

      function closeToc() {
        tocEl.hidden = true;
        tocBtn.setAttribute('aria-expanded', 'false');
      }

      function toggleToc() {
        if (tocBtn.disabled) return;
        if (tocEl.hidden) {
          if (!tocEl.innerHTML) return;
          tocEl.hidden = false;
          tocBtn.setAttribute('aria-expanded', 'true');
          tocEl.scrollTop = 0;
        } else {
          closeToc();
        }
      }

      function gotoHeading(id) {
        var target = document.getElementById(id);
        if (!target) return;
        var top = target.getBoundingClientRect().top - readEl.getBoundingClientRect().top + readEl.scrollTop - 12;
        readEl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      }

      /**
       * 正文里的链接：**必须自己拦**。
       * 宿主是 WebView2，`<a target="_blank">` 既不会弹浏览器也没有新窗口事件，点了就是没反应；
       * 外部链接统一交 `api.openUrl`（宿主已经有这条命令，doc-list 一直在用），文内 `#锚点` 自己滚。
       */
      function openLink(href) {
        var url = String(href || '').trim();
        if (!url) return;
        if (url.charAt(0) === '#') {
          var raw = decodeURIComponent(url.slice(1));
          var el =
            document.getElementById(raw) ||
            document.getElementById('kb-h-' + raw) ||
            readEl.querySelector('[id="' + raw.replace(/["\\]/g, '') + '"]');
          // 中文文档里的锚点多半写成标题原文（`[见下](#二、删除)`），宿主给的 id 是哈希，所以再按标题文字找一遍
          if (!el) {
            var hs = readEl.querySelectorAll('h1,h2,h3,h4,h5,h6');
            for (var i = 0; i < hs.length; i++) {
              var ht = (hs[i].textContent || '').trim();
              if (ht === raw || ht.indexOf(raw) === 0) {
                el = hs[i];
                break;
              }
            }
          }
          if (el) {
            var top = el.getBoundingClientRect().top - readEl.getBoundingClientRect().top + readEl.scrollTop - 12;
            readEl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
          } else {
            toast('这段文档里没有「' + raw + '」这个位置');
          }
          return;
        }
        if (!/^(https?:|mailto:)/i.test(url)) {
          toast('这个链接打不开：' + url);
          return;
        }
        if (typeof api.openUrl !== 'function') {
          toast('当前版本不能打开外部链接，请更新 UrbanSafe');
          return;
        }
        try {
          Promise.resolve(api.openUrl(url)).catch(function (e) {
            toast('打开链接失败：' + (e && e.message ? e.message : String(e)));
          });
        } catch (e) {
          toast('打开链接失败：' + (e && e.message ? e.message : String(e)));
        }
      }

      /* --- 右栏：正文 --- */
      /** fromUser：只有用户自己点选才写「上次读到哪」，自动打开不会覆盖 */
      function openDoc(d, fromUser) {
        var tocWasOpen = !tocEl.hidden;
        cur = d || null;
        renderTree();
        closeToc();
        if (!d) {
          copyBtn.disabled = true;
          tocBtn.disabled = true;
          tocEl.innerHTML = '';
          metaEl.textContent = '';
          readEl.innerHTML =
            '<div class="kb-empty">' +
            '<p class="kb-empty-t">' +
            (docs.length ? '从左侧选一篇文档' : 'knowledge 文件夹里还没有 markdown') +
            '</p>' +
            (docs.length ? '' : '<p class="kb-empty-s">把 .md 文件放进下面这个文件夹，重开软件或点右上角「刷新」：<br><code>' + esc(dir) + '</code></p>') +
            '</div>';
          return;
        }
        copyBtn.disabled = false;
        metaEl.innerHTML =
          '<span class="kb-meta-t">' + esc(d.name) + '</span>' +
          '<span class="kb-meta-s">' + esc(d.folder ? d.folder + '/' : '') + esc(d.rel.split('/').pop()) + '　' + fmtSize(d.size) + (d.mtime ? '　更新于 ' + fmtTime(d.mtime) : '') + '</span>';
        var out = renderMd(d.text);
        readEl.innerHTML = '<article class="kb-doc">' + out.html + '</article>';
        readEl.scrollTop = 0;
        renderToc(out.toc);
        // 上一篇开着目录就继续开着，别每点一篇都收一次
        if (tocWasOpen && tocEl.__toc.length) {
          tocEl.hidden = false;
          tocBtn.setAttribute('aria-expanded', 'true');
        }
        if (fromUser && d.id !== lastId) saveLast(d.id);
      }

      /* --- 扫描 --- */
      function applyScan(res) {
        docs = (res && res.docs) || [];
        folders = (res && res.folders) || [];
        dir = (res && res.dir) || 'knowledge';
        root.__problems = ((res && res.problems) || []).map(function (p) {
          return (p.file || '') + '：' + (p.message || '');
        });
        // 老版本宿主只给文档、不给目录清单：那就从文档的 folder 反推，分类照样能折叠
        if (!folders.length && docs.length) {
          var seen = {};
          docs.forEach(function (d) {
            if (d.folder) seen[d.folder] = true;
          });
          folders = Object.keys(seen);
        }
        // 搜索预计算：文件名一份、正文一份小写副本（全库正文上限 8 MB，够用）
        docs.forEach(function (d) {
          d.__name = (d.name + ' ' + d.rel).toLowerCase();
          d.__text = String(d.text || '').toLowerCase();
        });
        renderFoot();
        var keep = null;
        if (cur) {
          keep = docs.filter(function (d) {
            return d.id === cur.id;
          })[0] || null;
        }
        if (!keep && lastId) {
          keep = docs.filter(function (d) {
            return d.id === lastId;
          })[0] || null;
        }
        if (!keep && docs.length) keep = docs[0];
        openDoc(keep);
      }

      function load(keepCurrent) {
        treeEl.innerHTML = '<p class="kb-tip">正在读取…</p>';
        if (typeof api.kbScan !== 'function') {
          treeEl.innerHTML = '';
          readEl.innerHTML =
            '<div class="kb-empty"><p class="kb-empty-t">当前宿主版本没有知识库接口</p>' +
            '<p class="kb-empty-s">需要 UrbanSafe 更新到带 kb_scan 的版本。</p></div>';
          return Promise.resolve();
        }
        return Promise.resolve(api.kbScan())
          .then(function (res) {
            if (!alive) return;
            if (!keepCurrent) cur = null;
            applyScan(res || {});
          })
          .catch(function (e) {
            if (!alive) return;
            treeEl.innerHTML = '';
            readEl.innerHTML =
              '<div class="kb-empty"><p class="kb-empty-t">读取知识库失败</p><p class="kb-empty-s">' +
              esc(e && e.message ? e.message : String(e)) +
              '</p></div>';
          });
      }

      /* --- 事件 --- */
      function openFolder() {
        var btn = root.querySelector('[data-act="folder"]');
        if (!btn || typeof api.openKnowledgeDir !== 'function') return;
        try {
          Promise.resolve(api.openKnowledgeDir()).catch(function () {
            btn.textContent = '打不开';
            window.setTimeout(function () {
              btn.textContent = '打开文件夹';
            }, 1600);
          });
        } catch (e) {
          /* 老宿主没有这条命令，点了没反应即可 */
        }
      }

      function onClick(ev) {
        var t = ev.target;
        // 正文里的链接最先拦：默认行为在 WebView2 里点了没反应（见 openLink）
        var link = t.closest ? t.closest('a.kb-link') : null;
        if (link) {
          ev.preventDefault();
          ev.stopPropagation();
          openLink(link.getAttribute('href'));
          return;
        }
        // 改分类名：按钮单独拦住，别让它冒泡成「折叠/展开」
        var ed = t.closest ? t.closest('[data-rename]') : null;
        if (ed) {
          ev.stopPropagation();
          startRename(ed.getAttribute('data-rename'));
          return;
        }
        if (t.hasAttribute && t.hasAttribute('data-renaming')) return;
        var fold = t.closest ? t.closest('[data-fold]') : null;
        if (fold) {
          toggleFold(fold.getAttribute('data-fold'));
          return;
        }
        var go = t.closest ? t.closest('[data-goto]') : null;
        if (go) {
          gotoHeading(go.getAttribute('data-goto'));
          return;
        }
        var copyCode = t.closest ? t.closest('[data-copy-code]') : null;
        if (copyCode) {
          var codeEl = copyCode.closest('.kb-code');
          var pre = codeEl ? codeEl.querySelector('code') : null;
          copyText(pre ? pre.textContent : '').then(function () {
            copyCode.textContent = '已复制';
            window.setTimeout(function () {
              copyCode.textContent = '复制';
            }, 1400);
          });
          return;
        }
        var item = t.closest ? t.closest('[data-doc]') : null;
        if (item) {
          var id = item.getAttribute('data-doc');
          var d = docs.filter(function (x) {
            return x.id === id;
          })[0];
          if (d) openDoc(d, true);
          return;
        }
        var act = t.closest ? t.closest('[data-act]') : null;
        if (!act) return;
        var name = act.getAttribute('data-act');
        if (name === 'reload') {
          load(true);
        } else if (name === 'toc') {
          toggleToc();
        } else if (name === 'folder') {
          openFolder();
        } else if (name === 'copy' && cur) {
          copyText(cur.text).then(function () {
            copyBtn.textContent = '已复制';
            window.setTimeout(function () {
              copyBtn.textContent = '复制全文';
            }, 1400);
          });
        }
      }

      var inputTimer = 0;
      function onInput() {
        query = qEl.value || '';
        window.clearTimeout(inputTimer);
        inputTimer = window.setTimeout(renderTree, 90);
      }

      /** 键盘也能折叠：分类行是 role=button，回车/空格都算点一下（输入框里不算） */
      function onTreeKey(ev) {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        var t = ev.target;
        if (t && t.tagName === 'INPUT') return;
        var fold = t && t.closest ? t.closest('[data-fold]') : null;
        if (!fold) return;
        ev.preventDefault();
        toggleFold(fold.getAttribute('data-fold'));
      }

      function boot() {
        var get = data && typeof data.get === 'function' ? data.get.bind(data) : null;
        var pre = Promise.resolve();
        // localStorage 里没有（第一次用、或换了机器），才去问 plugin_kv
        if (!lastId && get) {
          pre = Promise.resolve(get(LAST_KEY))
            .then(function (v) {
              if (alive && typeof v === 'string' && v) lastId = v;
            })
            .catch(function () {
              /* 记不住上次也没关系 */
            });
        }
        var foldInLs = false;
        try {
          foldInLs = !!window.localStorage.getItem(LS_FOLD);
        } catch (e) {
          foldInLs = false;
        }
        if (!foldInLs && get) {
          pre = pre.then(function () {
            return Promise.resolve(get(FOLD_KEY))
              .then(function (v) {
                if (!alive || typeof v !== 'string' || !v) return;
                try {
                  JSON.parse(v).forEach(function (p) {
                    if (p) collapsed[String(p)] = true;
                  });
                } catch (e) {
                  /* 存坏了就当全展开 */
                }
              })
              .catch(function () {
                /* 折起状态丢了不影响读文档 */
              });
          });
        }
        return pre.then(function () {
          if (alive) load(false);
        });
      }

      root.addEventListener('click', onClick);
      qEl.addEventListener('input', onInput);
      treeEl.addEventListener('keydown', onTreeKey);

      boot();

      return function () {
        alive = false;
        window.clearTimeout(inputTimer);
        window.clearTimeout(toastTimer);
        window.removeEventListener('resize', fit);
        root.removeEventListener('click', onClick);
        qEl.removeEventListener('input', onInput);
        treeEl.removeEventListener('keydown', onTreeKey);
      };
    },
  });
})();