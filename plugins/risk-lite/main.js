/* 风险辨识 —— UrbanSafe 示例插件（也是模板）
 *
 * 规则（宿主加载器只认这几条）：
 *   1. 顶部调用一次 UrbanSafePlugins.register({ id, render })，id 必须与文件夹同名；
 *   2. render(el, ctx) 里自己画界面，el 是宿主给的容器（已有页面内边距）；
 *   3. 返回一个函数 = 切走时的清理；异步初始化返回 Promise 也行；
 *   4. 插件数据只能走 ctx.data（存在 plugin_kv 表），不要指望能建表、改底座业务数据。
 *
 * ctx 里有什么：
 *   h / React       —— 想用 React 也可以，但不强求，这个示例就是纯 DOM
 *   project         —— 当前工程 { id, name, code }
 *   data.get/set/list/delete —— 插件私有键值，键 ≤120 字、值 ≤256 KB
 *   api             —— 宿主全套只读接口（基础数据等），详见 docs\插件开发指南.md
 *   openTool(id)    —— 跳到别的工具页
 *   asset(file)     —— 插件自己目录里的静态文件地址
 */
(function () {
  'use strict';

  var KEY = 'items';
  /* 风险清单按工程分开存：items/<工程id>。风险辨识本来就是逐项目的（作业活动、等级、
     措施都随工序变），以前一个键全工程共用，切工程会看到别的项目的清单。
     老键 items 保留作迁移来源，搬过一次就不再读。 */
  var KEY_PREFIX = 'items/';
  var LEVELS = ['低', '一般', '较大', '重大'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  UrbanSafePlugins.register({
    id: 'risk-lite',

    render: function (el, ctx) {
      var items = [];
      var draft = { act: '', level: '一般', step: '' };
      var pid = (ctx.project && ctx.project.id) || 'default';
      function key() {
        return KEY_PREFIX + pid;
      }

      el.innerHTML =
        '<div class="risk-lite">' +
        '  <div class="rl-stats">' +
        '    <div class="rl-stat"><b data-stat="all">0</b><span>风险条目</span></div>' +
        '    <div class="rl-stat"><b data-stat="high">0</b><span>较大及以上</span></div>' +
        '    <div class="rl-stat"><b data-stat="act">0</b><span>涉及作业活动</span></div>' +
        '  </div>' +
        '  <div class="rl-card">' +
        '    <div class="rl-head">' +
        '      <span class="rl-title">风险清单</span>' +
        '      <span class="rl-hint">按作业活动登记，等级与措施一起写，便于班前交底</span>' +
        '    </div>' +
        '    <div class="rl-form">' +
        '      <input data-f="act" placeholder="作业活动，如：高处临边作业" />' +
        '      <select data-f="level">' +
        LEVELS.map(function (l) {
          return '<option' + (l === draft.level ? ' selected' : '') + '>' + l + '</option>';
        }).join('') +
        '      </select>' +
        '      <input data-f="step" placeholder="控制措施，如：系挂安全带、设置防护栏杆" />' +
        '      <button type="button" data-add>添加</button>' +
        '    </div>' +
        '    <div data-body></div>' +
        '  </div>' +
        '  <div class="rl-hint">风险清单按工程分开记录：当前为「' +
        esc(ctx.project.name) +
        '」，换工程看到的是那一套。</div>' +
        '</div>';

      var body = el.querySelector('[data-body]');
      var addBtn = el.querySelector('[data-add]');

      el.querySelectorAll('[data-f]').forEach(function (input) {
        input.addEventListener('input', function () {
          draft[input.getAttribute('data-f')] = input.value;
        });
        input.addEventListener('change', function () {
          draft[input.getAttribute('data-f')] = input.value;
        });
      });

      function save() {
        return ctx.data.set(key(), JSON.stringify(items)).catch(function (e) {
          ctx.notify ? ctx.notify('保存失败：' + e) : console.error(e);
        });
      }

      function paint() {
        var high = items.filter(function (i) {
          return i.level === '较大' || i.level === '重大';
        }).length;
        var acts = {};
        items.forEach(function (i) {
          acts[i.act] = 1;
        });
        el.querySelector('[data-stat="all"]').textContent = String(items.length);
        el.querySelector('[data-stat="high"]').textContent = String(high);
        el.querySelector('[data-stat="act"]').textContent = String(Object.keys(acts).length);

        if (!items.length) {
          body.innerHTML =
            '<div class="rl-empty">还没有风险条目。在上面填作业活动、选等级、写控制措施，点「添加」。</div>';
          return;
        }
        body.innerHTML =
          '<table><thead><tr>' +
          '<th style="width:26%">作业活动</th><th style="width:12%">风险等级</th>' +
          '<th>控制措施</th><th style="width:72px"></th>' +
          '</tr></thead><tbody>' +
          items
            .map(function (i) {
              return (
                '<tr><td>' +
                esc(i.act) +
                '</td><td><span class="rl-pill" data-level="' +
                esc(i.level) +
                '">' +
                esc(i.level) +
                '</span></td><td>' +
                esc(i.step || '—') +
                '</td><td><button type="button" class="rl-quiet" data-del="' +
                esc(i.id) +
                '">删除</button></td></tr>'
              );
            })
            .join('') +
          '</tbody></table>';
      }

      addBtn.addEventListener('click', function () {
        var act = draft.act.trim();
        if (!act) {
          addBtn.textContent = '先写作业活动';
          setTimeout(function () {
            addBtn.textContent = '添加';
          }, 1200);
          return;
        }
        items.unshift({
          id: 'r' + Date.now().toString(36),
          act: act,
          level: draft.level,
          step: draft.step.trim(),
        });
        draft.act = '';
        draft.step = '';
        var actInput = el.querySelector('[data-f="act"]');
        var stepInput = el.querySelector('[data-f="step"]');
        if (actInput) actInput.value = '';
        if (stepInput) stepInput.value = '';
        paint();
        void save();
        if (actInput) actInput.focus();
      });

      body.addEventListener('click', function (ev) {
        var btn = ev.target.closest && ev.target.closest('[data-del]');
        if (!btn) return;
        var id = btn.getAttribute('data-del');
        items = items.filter(function (i) {
          return i.id !== id;
        });
        paint();
        void save();
      });

      function applyRaw(raw) {
        if (!raw) return false;
        try {
          var parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            items = parsed;
            return true;
          }
        } catch (e) {
          console.warn('风险辨识：插件数据解析失败，按空清单处理', e);
        }
        return false;
      }

      ctx.data
        .get(key())
        .then(function (raw) {
          if (applyRaw(raw)) {
            paint();
            return;
          }
          /* 老版本所有工程共用一个 items 键：第一次读到就归入当前工程，并提示一次 */
          return ctx.data.get(KEY).then(function (old) {
            if (!applyRaw(old)) {
              paint();
              return;
            }
            paint();
            ctx.data.set(key(), JSON.stringify(items)).catch(function () {});
            /* 老键搬完就删掉：留着的话，换到另一个工程又会把同一份清单搬过去 */
            ctx.data.delete(KEY).catch(function () {});
            var hint = el.querySelector('.rl-hint');
            if (hint && items.length) {
              hint.textContent =
                '风险清单原有 ' + items.length + ' 条已归入当前工程「' +
                (ctx.project.name || '未命名') + '」，其他工程从空白开始；以后各工程分开记录。';
            }
          });
        })
        .catch(function (e) {
          console.error(e);
          body.innerHTML = '<div class="rl-empty">插件数据读取失败：' + esc(e) + '</div>';
        });

      paint();
      return function () {
        items = [];
      };
    },
  });
})();