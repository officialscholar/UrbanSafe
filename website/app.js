/* UrbanSafe 官网脚本：主题、锚点高亮、入场动画、截图放大、版本信息。
   无依赖，失败一律静默降级（页面本身可直接阅读）。 */

(function () {
  'use strict';

  var REPO = 'officialscholar/UrbanSafe';
  var root = document.documentElement;

  /* ---------- 1. 主题 ---------- */

  var STORE_KEY = 'urbsafe-site-theme';
  var themeBtn = document.getElementById('theme-toggle');

  function systemPrefersDark() {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function applyTheme(mode) {
    // mode: 'auto' | 'light' | 'dark'
    var resolved = mode === 'auto' ? (systemPrefersDark() ? 'dark' : 'light') : mode;
    root.setAttribute('data-theme', resolved);
    if (themeBtn) {
      themeBtn.setAttribute('aria-pressed', resolved === 'dark' ? 'true' : 'false');
      themeBtn.title = resolved === 'dark' ? '切换到浅色外观' : '切换到深色外观';
    }
  }

  var saved = null;
  try {
    saved = localStorage.getItem(STORE_KEY);
  } catch (e) {
    saved = null;
  }
  applyTheme(saved || 'auto');

  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      try {
        localStorage.setItem(STORE_KEY, next);
      } catch (e) {
        /* 忽略隐私模式下的写入失败 */
      }
    });
  }

  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onChange = function () {
      var cur = null;
      try {
        cur = localStorage.getItem(STORE_KEY);
      } catch (e) {
        cur = null;
      }
      if (!cur || cur === 'auto') applyTheme('auto');
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }

  /* ---------- 2. 最新版本信息 ---------- */

  function formatSize(bytes) {
    if (!bytes || !isFinite(bytes)) return '';
    var mb = bytes / 1048576;
    return '约 ' + mb.toFixed(mb >= 10 ? 0 : 1) + ' MB';
  }

  function formatDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var p = function (n) {
      return n < 10 ? '0' + n : '' + n;
    };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function setAll(selector, text) {
    if (!text) return;
    document.querySelectorAll(selector).forEach(function (el) {
      el.textContent = text;
    });
  }

  function loadRelease() {
    if (!window.fetch) return;
    fetch('https://api.github.com/repos/' + REPO + '/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' }
    })
      .then(function (r) {
        if (!r.ok) throw new Error('http ' + r.status);
        return r.json();
      })
      .then(function (rel) {
        if (!rel) return;
        var tag = rel.tag_name || rel.name || '';
        var asset = (rel.assets || []).filter(function (a) {
          return /portable\.zip$/i.test(a.name || '');
        })[0];

        setAll('[data-version]', tag ? (tag.charAt(0) === 'v' ? tag : 'v' + tag) : '');
        setAll('[data-date]', formatDate(rel.published_at));
        if (asset) {
          setAll('[data-size]', formatSize(asset.size));
          document.querySelectorAll('[data-download]').forEach(function (a) {
            a.href = asset.browser_download_url;
          });
        } else {
          document.querySelectorAll('[data-download]').forEach(function (a) {
            a.href = rel.html_url;
          });
        }
      })
      .catch(function () {
        /* 离线或限流：保留页面里的静态版本信息 */
      });
  }

  loadRelease();

  /* ---------- 3. 锚点高亮 ---------- */

  var navLinks = Array.prototype.slice.call(
    document.querySelectorAll('.nav-links a[href^="#"]')
  );
  var watched = ['why', 'tools', 'detail', 'download']
    .map(function (id) {
      return document.getElementById(id);
    })
    .filter(Boolean);

  function markActive(id) {
    navLinks.forEach(function (a) {
      var hit = a.getAttribute('href') === '#' + id;
      a.classList.toggle('is-active', hit);
      if (hit) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    });
  }

  if ('IntersectionObserver' in window && watched.length) {
    var navObserver = new IntersectionObserver(
      function (entries) {
        var best = null;
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            if (!best || en.intersectionRatio > best.intersectionRatio) best = en;
          }
        });
        if (best) markActive(best.target.id);
      },
      { rootMargin: '-30% 0px -55% 0px', threshold: [0.01, 0.25, 0.5] }
    );
    watched.forEach(function (el) {
      navObserver.observe(el);
    });
  }

  /* ---------- 4. 入场动画 ---------- */

  var reduceMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 截图 / 自动化（headless 自带 navigator.webdriver）与 ?still=1 时直接呈现全部内容，
  // 避免滚动触发式动画在静态截图里留下空白。
  var skipReveal =
    reduceMotion || /[?&]still=1/.test(location.search) || navigator.webdriver === true;

  if ('IntersectionObserver' in window && !skipReveal) {
    var revealTargets = document.querySelectorAll(
      '.value, .group, .feature, .section-head, .dl-card, .faq details'
    );
    revealTargets.forEach(function (el) {
      el.classList.add('reveal');
    });
    var revealObserver = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            en.target.classList.add('is-in');
            revealObserver.unobserve(en.target);
          }
        });
      },
      { rootMargin: '0px 0px -10% 0px', threshold: 0.08 }
    );
    revealTargets.forEach(function (el) {
      revealObserver.observe(el);
    });
  }

  /* ---------- 5. 截图放大 ---------- */

  var box = document.getElementById('lightbox');
  var boxImg = box ? box.querySelector('img') : null;
  var boxClose = document.getElementById('lightbox-close');
  var lastFocus = null;

  function openBox(src, alt) {
    if (!box || !boxImg) return;
    lastFocus = document.activeElement;
    boxImg.src = src;
    boxImg.alt = alt || '';
    box.classList.add('is-open');
    document.body.style.overflow = 'hidden';
    if (boxClose) boxClose.focus();
  }

  function closeBox() {
    if (!box) return;
    box.classList.remove('is-open');
    document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  document.querySelectorAll('[data-zoom]').forEach(function (img) {
    img.setAttribute('tabindex', '0');
    img.setAttribute('role', 'button');
    img.setAttribute('aria-label', (img.alt || '截图') + '（点击放大）');
    img.addEventListener('click', function () {
      openBox(img.currentSrc || img.src, img.alt);
    });
    img.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openBox(img.currentSrc || img.src, img.alt);
      }
    });
  });

  if (box) {
    box.addEventListener('click', function (e) {
      if (e.target === box) closeBox();
    });
  }
  if (boxClose) boxClose.addEventListener('click', closeBox);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && box && box.classList.contains('is-open')) closeBox();
  });

  /* ---------- 6. 静态截图辅助（?scroll=N 定位，仅供自动化截长页） ---------- */

  var scrollTo = parseInt((location.search.match(/[?&]scroll=(\d+)/) || [])[1] || '', 10);
  if (!isNaN(scrollTo)) {
    root.style.scrollBehavior = 'auto';
    var jump = function () {
      window.scrollTo(0, scrollTo);
    };
    jump();
    window.addEventListener('load', jump);
    setTimeout(jump, 120);
  }
})();