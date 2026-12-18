/* 知识合集 —— UrbanSafe 插件：把程序目录 knowledge\ 下的 markdown 当资料架读
 *
 * 定位：**只读**。文档放在程序目录 `knowledge\` 里（或 `data\knowledge\`），
 * 重开软件就在导航「工作台 → 知识合集」里看到；这里不提供任何编辑、保存、重命名，
 * 复制靠选中文字或「复制全文」。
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
    // 链接：只放行 http(s) / mailto，其余当普通文字（避免点出协议错误页）
    s = s.replace(/\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, function (_, text, href) {
      if (/^(https?:|mailto:)/i.test(href)) {
        return (
          '<a class="kb-link" href="' + href + '" target="_blank" rel="noopener noreferrer">' +
          (text || href) +
          '</a>'
        );
      }
      return '<span class="kb-link-off" title="' + href + '">' + (text || href) + '</span>';
    });
    // <https://…> 形式的裸链接
    s = s.replace(/&lt;(https?:[^\s&]+)&gt;/g, function (_, url) {
      return '<a class="kb-link" href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + '</a>';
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
        '</section>';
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
      var dir = '';
      var cur = null;
      var query = '';
      var lastId = '';
      try {
        lastId = window.localStorage.getItem(LS_KEY) || '';
      } catch (e) {
        lastId = '';
      }
      var alive = true;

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

      /* --- 左栏：目录 --- */
      function itemHtml(d, extra) {
        var on = cur && cur.id === d.id;
        return (
          '<button type="button" class="kb-item' + (on ? ' is-on' : '') +
          '" data-doc="' + esc(d.id) + '"' + (on ? ' aria-current="true"' : '') +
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

        if (!hitName.length && !hitText.length) {
          treeEl.innerHTML = '<p class="kb-tip">' + (docs.length ? '没有匹配的内容' : '暂无文档') + '</p>';
          return;
        }

        var html = '';
        // 没搜索时按文件夹分组；搜索时先列文件名命中，再列正文命中
        if (!q) {
          var groups = {};
          hitName.forEach(function (d) {
            (groups[d.folder || ''] = groups[d.folder || ''] || []).push(d);
          });
          Object.keys(groups)
            .sort(function (a, b) {
              if (!a) return -1;
              if (!b) return 1;
              return a.localeCompare(b, 'zh');
            })
            .forEach(function (folder) {
              if (folder) {
                html += '<div class="kb-grp" title="' + esc(folder) + '">' + esc(folder) + '</div>';
              }
              groups[folder].forEach(function (d) {
                html += itemHtml(d);
              });
            });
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
      }

      function renderFoot() {
        if (!docs.length) {
          footEl.innerHTML = '';
          return;
        }
        var probs = (root.__problems || []).length;
        footEl.innerHTML =
          '<span>共 ' + docs.length + ' 篇</span>' +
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
        dir = (res && res.dir) || 'knowledge';
        root.__problems = ((res && res.problems) || []).map(function (p) {
          return (p.file || '') + '：' + (p.message || '');
        });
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

      function boot() {
        var pre = Promise.resolve();
        // localStorage 里没有（第一次用、或换了机器），才去问 plugin_kv
        if (!lastId && data && typeof data.get === 'function') {
          pre = Promise.resolve(data.get(LAST_KEY))
            .then(function (v) {
              if (alive && typeof v === 'string' && v) lastId = v;
            })
            .catch(function () {
              /* 记不住上次也没关系 */
            });
        }
        return pre.then(function () {
          if (alive) load(false);
        });
      }

      root.addEventListener('click', onClick);
      qEl.addEventListener('input', onInput);

      boot();

      return function () {
        alive = false;
        window.clearTimeout(inputTimer);
        window.removeEventListener('resize', fit);
        root.removeEventListener('click', onClick);
        qEl.removeEventListener('input', onInput);
      };
    },
  });
})();