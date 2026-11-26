/* HILL Overtime – cầu nối PWA
 * - Thay google.script.run (chỉ chạy trong Apps Script) bằng fetch tới Web App API.
 * - Hỏi mã truy cập 1 lần, nhớ trên thiết bị.
 * - Mất mạng: đọc bản lưu gần nhất, ghi thay đổi vào hàng đợi rồi tự gửi lên sheet khi có mạng.
 * Giao diện cũ giữ nguyên, vẫn gọi google.script.run.xxx như trước. */
(function () {
  'use strict';
  var CFG = window.HILL_CONFIG || {};
  var K = { token: 'hill.token', cache: 'hill.cache', queue: 'hill.queue',
            push: 'hill.push', fcmTok: 'hill.fcmTok', pushAt: 'hill.pushAt', pushGio: 'hill.pushGio', notifyHide: 'hill.notifyHide' };
  var TIMEOUT = 30000;
  var offline = !navigator.onLine;
  var gated = false;      // true: đang bị chặn bởi màn hình bắt buộc cài app, chưa được gọi API / hỏi mã

  function $(id) { return document.getElementById(id); }
  function get(k) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function del(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function p2(n) { return String(n).padStart(2, '0'); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function localIso() {        // ngày theo đồng hồ của máy đang dùng (không phụ thuộc múi giờ của sheet)
    var n = new Date();
    return n.getFullYear() + '-' + p2(n.getMonth() + 1) + '-' + p2(n.getDate());
  }
  function netErr(m) { var e = new Error(m || 'Không có kết nối mạng'); e.net = true; return e; }

  /* ---------- màn hình khởi động: tắt khi số liệu đã tải xong (tối thiểu 0,8 giây cho khỏi chớp) ---------- */
  var splashAt = Date.now(), splashGone = false;
  function hideSplash(now) {
    if (splashGone) return;
    splashGone = true;
    var el = $('splash');
    if (!el) return;
    var wait = now ? 0 : Math.max(0, 800 - (Date.now() - splashAt));
    setTimeout(function () {
      /* index.html lo phần intro (logo tách đôi). Không có thì tắt kiểu cũ. */
      if (window.hillSplashOut) { window.hillSplashOut(el, !!now); return; }
      el.classList.add('out');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 500);
    }, wait);
  }

  /* ---------- giao diện phụ: thanh trạng thái + hộp nhập mã ---------- */
  function buildUi() {
    document.body.insertAdjacentHTML('beforeend',
      '<div class="netbar glass" id="hillNet" hidden role="status"></div>' +
      '<div class="sheet" id="hillLock" hidden><div class="panel glass">' +
      '<div class="grab"></div><h3>Nhập mã truy cập</h3>' +
      '<input id="hillLockIn" type="password" autocomplete="current-password" placeholder="Mã truy cập" aria-label="Mã truy cập">' +
      '<div class="hint" id="hillLockMsg"></div>' +
      '<button class="primary" id="hillLockGo">Vào app</button></div></div>');
  }

  /* ---------- gọi API ---------- */
  function post(body) {
    var url = CFG.API_URL;
    if (!url || url.indexOf('/macros/') < 0) {
      return Promise.reject(new Error('Chưa dán địa chỉ Web App vào file config.js'));
    }
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, TIMEOUT) : 0;
    // text/plain để trình duyệt không gửi preflight (Apps Script không trả lời OPTIONS)
    return fetch(url, {
      method: 'POST', redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      signal: ctl ? ctl.signal : undefined
    }).then(function (r) { clearTimeout(timer); return r; },
            function () { clearTimeout(timer); throw netErr(); })
      .then(function (r) {
        if (!r.ok) throw netErr('Máy chủ phản hồi lỗi ' + r.status);
        return r.json().catch(function () {
          throw new Error('Phản hồi không hợp lệ. Kiểm tra Deploy: "Ai có quyền truy cập" phải là "Bất kỳ ai".');
        });
      })
      .then(function (j) {
        if (j && j.ok) return j;
        var e = new Error((j && j.error) || 'Lỗi không rõ');
        e.code = j && j.code;
        throw e;
      });
  }

  var asking = null;
  function askToken(msg) {
    if (asking) return asking;
    asking = new Promise(function (resolve) {
      var box = $('hillLock'), inp = $('hillLockIn');
      hideSplash(true);                       // để hộp nhập mã không bị che
      $('hillLockMsg').textContent = msg || 'Nhập một lần, thiết bị này sẽ nhớ.';
      box.hidden = false;
      setTimeout(function () { inp.focus(); }, 80);
      function go() {
        var v = inp.value.trim();
        if (!v) return;
        inp.value = ''; box.hidden = true; asking = null;
        set(K.token, v); resolve(v);
      }
      $('hillLockGo').onclick = go;
      inp.onkeydown = function (e) { if (e.key === 'Enter') go(); };
    });
    return asking;
  }

  function call(action, payload, tries) {
    if (gated) return new Promise(function () {});     // chưa cài app thì không gọi gì, không hỏi mã
    tries = tries || 0;
    var used = null, t = get(K.token);
    return (t ? Promise.resolve(t) : askToken()).then(function (tk) {
      used = tk;
      var b = { action: action, token: tk };
      for (var k in payload) b[k] = payload[k];
      return post(b);
    }).catch(function (e) {
      if (e && e.code === 'AUTH' && tries < 8) {
        var now = get(K.token);
        if (now && now !== used) return call(action, payload, tries + 1);   // mã đã được nhập lại ở nơi khác
        del(K.token);
        return askToken('Mã chưa đúng, nhập lại nhé.').then(function () { return call(action, payload, tries + 1); });
      }
      throw e;
    });
  }

  /* ---------- bản lưu trên máy + hàng đợi ---------- */
  function queue() { return get(K.queue) || []; }
  function rowOf(data, iso) {
    var rs = (data && data.rows) || [];
    for (var i = 0; i < rs.length; i++) if (rs[i].d === iso) return rs[i];
    return null;
  }
  function applyTo(r, h, ra, rate) {     // cùng quy tắc với hàm save() trong giao diện
    var w = h > 0;
    r.h = w ? h : 0; r.t = w ? h * rate : 0; r.o = w ? ra : ''; r.n = w ? 'GOOD' : 'Không sao';
  }
  function patchCache(iso, h, ra) {
    var c = get(K.cache), r = c && rowOf(c, iso);
    if (r) { applyTo(r, h, ra, c.rate); set(K.cache, c); }
  }
  function putRec(rec) {
    var c = get(K.cache);
    if (!c || !rec || queue().some(function (x) { return x.iso === rec.d; })) return;
    for (var i = 0; i < c.rows.length; i++) if (c.rows[i].r === rec.r) { c.rows[i] = rec; break; }
    set(K.cache, c);
  }
  function applyQueue(d) {
    queue().forEach(function (it) { var r = rowOf(d, it.iso); if (r) applyTo(r, it.h, it.ra, d.rate); });
    return d;
  }
  function enqueue(iso, h, ra) {
    var q = queue().filter(function (x) { return x.iso !== iso; });
    q.push({ iso: iso, h: h, ra: ra, t: Date.now() });
    set(K.queue, q);
    setOffline(true);
    var c = get(K.cache), r = c && rowOf(c, iso);
    return r ? clone(r) : {};
  }
  function drop(it) {
    set(K.queue, queue().filter(function (x) { return !(x.iso === it.iso && x.t === it.t); }));
  }

  function paint() {
    var el = $('hillNet');
    if (!el) return;
    var n = queue().length, txt = '';
    if (offline) txt = 'Đang offline' + (n ? ' · ' + n + ' thay đổi chờ đồng bộ' : '');
    else if (n) txt = 'Đang đồng bộ ' + n + ' thay đổi…';
    el.textContent = txt; el.hidden = !txt;
  }
  function setOffline(v) { offline = v; paint(); }

  var flushing = null;
  function flush() {
    if (flushing) return flushing;
    if (!queue().length) return Promise.resolve();
    function next() {
      var it = queue()[0];
      if (!it) return Promise.resolve();
      return call('saveDay', { iso: it.iso, hours: it.h, ra: it.ra }).then(function (j) {
        drop(it); putRec(j.rec); return next();
      }, function (e) {
        if (e && e.net) throw e;                                  // mất mạng: giữ nguyên hàng đợi
        drop(it); console.warn('Bỏ qua một thay đổi bị sheet từ chối:', e && e.message);
        return next();
      });
    }
    paint();
    flushing = next().then(function () { setOffline(false); }, function () { setOffline(true); })
      .then(function () { flushing = null; paint(); });
    return flushing;
  }

  /* ---------- 2 hàm giao diện đang dùng ---------- */
  function getData() {
    return flush().then(function () { return call('getData', {}); }).then(function (j) {
      var d = applyQueue(j.data);
      d.today = localIso();            // "hôm nay" lấy theo đồng hồ máy, tránh lệch khi múi giờ sheet khác Việt Nam
      set(K.cache, d); setOffline(false);
      return d;
    }, function (e) {
      var c = e && e.net ? get(K.cache) : null;
      if (!c) throw e;
      setOffline(true);
      var d = clone(c);
      d.today = localIso();
      return d;
    });
  }

  var chain = Promise.resolve();     // gửi lần lượt để sheet nhận đúng thứ tự
  function saveDay(iso, h, ra) {
    h = Number(h) || 0; ra = String(ra || '');
    patchCache(iso, h, ra);
    var job = chain.then(function () {
      return flush().then(function () {
        if (queue().length) return enqueue(iso, h, ra);           // còn việc tồn đọng nghĩa là đang offline
        return call('saveDay', { iso: iso, hours: h, ra: ra }).then(function (j) {
          setOffline(false); putRec(j.rec); return j.rec;
        }, function (e) {
          if (e && e.net) return enqueue(iso, h, ra);
          throw e;
        });
      });
    });
    chain = job.catch(function () {});
    return job;
  }

  /* google.script.run giả lập: giữ nguyên cách gọi của giao diện cũ */
  function Runner(ok, fail) { this._ok = ok; this._fail = fail; }
  Runner.prototype.withSuccessHandler = function (f) { return new Runner(f, this._fail); };
  Runner.prototype.withFailureHandler = function (f) { return new Runner(this._ok, f); };
  var API = { getData: getData, saveDay: saveDay };
  Object.keys(API).forEach(function (name) {
    Runner.prototype[name] = function () {
      var self = this;
      API[name].apply(null, arguments).then(
        function (v) { if (self._ok) self._ok(v); if (name === 'getData') hideSplash(); },
        function (e) { if (self._fail) self._fail(e); else console.error(e); if (name === 'getData') hideSplash(); });
    };
  });
  window.google = { script: { run: new Runner() } };

  /* ---------- nút "Cài app về máy" ----------
     Android / máy tính (Chrome, Edge): bấm là hiện hộp cài đặt của trình duyệt.
     iPhone và trình duyệt trong Zalo/Facebook: không cài tự động được nên hiện hướng dẫn từng bước. */
  (function () {
    var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
    var host = $('v-home'), anchor = host && host.querySelector('.cols');
    if (standalone || !host || !anchor) return;                 // đã cài rồi thì không hiện nút

    var ua = navigator.userAgent;
    var ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var inApp = /Zalo|FBAN|FBAV|FB_IAB|Messenger|Instagram|Line\/|MicroMessenger|TikTok|Snapchat/i.test(ua);
    var KEY = 'hill.installHide', DAY = 86400000, deferred = null;

    /* Điện thoại / máy tính bảng mở bằng trình duyệt: phải cài app trước rồi mới được nhập mã.
       Lối riêng cho chủ app: thêm #web vào cuối link một lần, máy đó sẽ nhớ và dùng thẳng trình duyệt. */
    var mobile = ios || /Android/i.test(ua);
    try { if (/[#&]web\b/.test(location.hash)) set('hill.web', 1); } catch (e) {}
    if (mobile && !get('hill.web')) { gated = true; buildGate(); return; }

    var bar = document.createElement('section');
    bar.className = 'card glass'; bar.id = 'hillInstall';
    bar.hidden = Date.now() < Number(get(KEY) || 0);
    bar.innerHTML =
      '<img src="icons/logo-mark.png" alt="" width="38" height="38">' +
      '<div class="tx"><b>Cài app về máy</b><small>Mở như app thường, dùng được cả khi mất mạng</small></div>' +
      '<button class="primary" id="hillInstallGo">Cài</button>' +
      '<button id="hillInstallX" aria-label="Để sau">×</button>';
    anchor.parentNode.insertBefore(bar, anchor);

    function how() {
      if (inApp) return { t: 'Mở bằng trình duyệt trước', copy: true, s: [
        'Bạn đang mở link trong ứng dụng khác (Zalo, Facebook...), chỗ này <b>không cài được</b>.',
        'Bấm nút <b>⋯</b> hoặc biểu tượng trình duyệt ở góc màn hình, chọn <b>Mở bằng trình duyệt</b> (Safari hoặc Chrome).',
        'Hoặc bấm <b>Sao chép link</b> bên dưới, rồi dán vào Safari/Chrome.',
        'Mở lại trang rồi bấm nút <b>Cài</b>.'] };
      if (ios) return { t: 'Cài app trên iPhone / iPad', s: [
        'Mở link này bằng <b>Safari</b> (không phải Zalo hay Facebook).',
        'Bấm nút <b>Chia sẻ</b> (hình vuông có mũi tên hướng lên) ở thanh dưới.',
        'Kéo xuống, chọn <b>Thêm vào MH chính</b>.',
        'Bấm <b>Thêm</b>. Biểu tượng HILL sẽ nằm ngoài màn hình chính.'] };
      return { t: 'Cài app về máy', s: [
        'Bấm menu <b>⋮</b> của trình duyệt (góc trên bên phải).',
        'Chọn <b>Cài đặt ứng dụng</b> hoặc <b>Thêm vào màn hình chính</b>.',
        'Bấm <b>Cài đặt</b>.'] };
    }

    function buildGate() {
      var c = how();
      var g = document.createElement('div');
      g.id = 'hillGate';
      g.innerHTML = '<div class="gw" id="hillGateBody">' +
        '<img src="icons/logo-mark.png" alt="" width="84" height="84">' +
        '<h2>Cài app HILL Overtime</h2>' +
        '<p>Cài app về màn hình chính trước, rồi mở app từ đó để nhập mã truy cập.</p>' +
        '<button class="primary" id="hillGateGo" hidden>Cài app ngay</button>' +
        '<div id="hillGateHow"><ol>' + c.s.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ol>' +
        (c.copy ? '<button class="primary" id="hillGateCopy">Sao chép link</button>' : '') + '</div>' +
        '<div class="foot">Đã cài rồi? Hãy mở app <b>HILL</b> ở màn hình chính, đừng mở lại link này.</div></div>';
      document.body.appendChild(g);
      if (c.copy) $('hillGateCopy').onclick = function () { copyLink(this); };

      function done() {
        $('hillGateBody').innerHTML = '<img src="icons/logo-mark.png" alt="" width="84" height="84">' +
          '<h2>Cài xong rồi!</h2><p>Giờ hãy mở app <b>HILL</b> ở màn hình chính để nhập mã và bắt đầu.</p>';
      }
      var ev = null;
      window.addEventListener('beforeinstallprompt', function (e) {
        e.preventDefault(); ev = e;
        $('hillGateGo').hidden = false; $('hillGateHow').hidden = true;
      });
      window.addEventListener('appinstalled', done);
      $('hillGateGo').onclick = function () {
        if (!ev) return;
        var e = ev; ev = null;
        e.prompt();
        e.userChoice.then(function (r) {
          if (r && r.outcome === 'accepted') done();
          else { $('hillGateGo').hidden = true; $('hillGateHow').hidden = false; }   // từ chối thì hiện hướng dẫn tay
        });
      };
    }

    function copyLink(btn) {
      var url = location.href.split('#')[0];
      function done() { btn.textContent = 'Đã sao chép ✓'; }
      function fallback() {
        var t = document.createElement('textarea');
        t.value = url; t.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(t); t.select();
        try { document.execCommand('copy'); done(); } catch (e) { window.prompt('Sao chép link này:', url); }
        document.body.removeChild(t);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, fallback);
      else fallback();
    }

    function showHow() {
      var c = how(), box = $('hillHow');
      if (box) box.parentNode.removeChild(box);
      document.body.insertAdjacentHTML('beforeend',
        '<div class="sheet" id="hillHow"><div class="panel glass"><div class="grab"></div><h3>' + c.t + '</h3><ol>' +
        c.s.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ol>' +
        (c.copy ? '<button class="primary" id="hillCopy">Sao chép link</button>' : '') +
        '<button class="ghost" id="hillHowOk">Đã hiểu</button></div></div>');
      box = $('hillHow');
      function close() { if (box.parentNode) box.parentNode.removeChild(box); }
      box.addEventListener('click', function (e) { if (e.target === box) close(); });
      $('hillHowOk').onclick = close;
      if (c.copy) $('hillCopy').onclick = function () { copyLink(this); };
    }

    $('hillInstallGo').onclick = function () {
      if (!deferred) { showHow(); return; }
      var ev = deferred; deferred = null;
      ev.prompt();
      ev.userChoice.then(function (r) { if (r && r.outcome === 'accepted') bar.hidden = true; });
    };
    $('hillInstallX').onclick = function () { set(KEY, Date.now() + 3 * DAY); bar.hidden = true; };
    window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferred = e; });
    window.addEventListener('appinstalled', function () { bar.hidden = true; del(KEY); });
  })();

  /* ---------- thông báo đẩy nhắc nhập giờ (qua Firebase Cloud Messaging) ----------
     Máy chủ (Apps Script) nhờ Firebase gửi thông báo mỗi tối. Ở đây chỉ lo: lấy "mã thiết bị" từ Firebase,
     gửi lên máy chủ, gửi thử và tắt. Thư viện Firebase (thư mục vendor) chỉ được tải khi thật sự cần. */
  (function () {
    var supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    var homeHost = $('v-home'), anchor = homeHost && homeHost.querySelector('.cols'), guide = $('v-guide');
    if (gated || !homeHost || !anchor || !guide) return;

    var gio = get(K.pushGio) || '22:45', DAY = 86400000, busy = false, msg = '', vapid = '';
    var hasSub = !!(get(K.push) && get(K.fcmTok));

    var card = document.createElement('section');
    card.className = 'card glass'; card.id = 'hillNotify'; card.hidden = true;
    card.innerHTML = '<div class="tx"><b>Nhắc nhập giờ mỗi tối</b><small id="hillNotifySub"></small></div>' +
      '<button class="primary" id="hillNotifyGo">Bật</button><button id="hillNotifyX" aria-label="Để sau">×</button>';
    anchor.parentNode.insertBefore(card, anchor);

    var box = document.createElement('section');
    box.className = 'card glass verbox'; box.id = 'hillPushBox';
    box.innerHTML = '<div class="tx"><b>Thông báo nhắc nhập giờ</b><small id="hillPushState"></small></div>' +
      '<div class="pbtns"><button class="ghost" id="hillPushTest" hidden>Gửi thử</button><button class="ghost" id="hillPushToggle">Bật</button></div>' +
      '<span id="hillPushMsg" role="status"></span>';
    guide.insertBefore(box, guide.querySelector('.verbox'));

    function shortUa() {
      var u = navigator.userAgent;
      return /iPhone|iPad|iPod/.test(u) ? 'iPhone/iPad' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac/.test(u) ? 'Mac' : 'Khác';
    }
    function viMsg(e) {                         // đổi lỗi của Firebase sang tiếng Việt dễ hiểu
      var c = (e && e.code) || '', m = (e && e.message) || '';
      if (c === 'messaging/permission-blocked') return 'Bạn đã chặn thông báo.';
      if (c === 'messaging/unsupported-browser') return 'Trình duyệt này không hỗ trợ thông báo của Firebase.';
      if (c === 'messaging/token-subscribe-failed') return 'Firebase từ chối đăng ký thiết bị. Kiểm tra khoá API và khoá Web Push trong ThongBao.gs. (' + m.slice(0, 120) + ')';
      if (c) return 'Lỗi ' + c + (m ? ': ' + m.slice(0, 120) : '');
      return m || 'Có lỗi, thử lại nhé.';
    }

    function refresh() {
      var perm = supported ? Notification.permission : 'unsupported', on = perm === 'granted' && hasSub;
      var st = $('hillPushState'), tg = $('hillPushToggle'), ts = $('hillPushTest');
      if (!supported) {
        st.textContent = 'Máy hoặc trình duyệt này chưa hỗ trợ thông báo đẩy. iPhone: cài app ra màn hình chính (iOS 16.4 trở lên) rồi mở app từ đó.';
        tg.hidden = true; ts.hidden = true;
      } else if (perm === 'denied') {
        st.textContent = 'Bạn đã chặn thông báo. Vào Cài đặt của máy, mục Thông báo của app HILL (hoặc của trình duyệt), bật lại rồi quay lại đây.';
        tg.hidden = true; ts.hidden = true;
      } else if (on) {
        st.textContent = 'Đang bật: nhắc lúc ' + gio + ' mỗi tối nếu bạn chưa nhập giờ hôm đó.';
        tg.hidden = false; tg.textContent = 'Tắt'; ts.hidden = false;
      } else {
        st.textContent = 'Đang tắt. Bật để nhận thông báo nhắc lúc ' + gio + ' mỗi tối.';
        tg.hidden = false; tg.textContent = 'Bật'; ts.hidden = true;
      }
      $('hillPushMsg').textContent = msg;
      $('hillNotifySub').textContent = msg || 'Thông báo đẩy lúc ' + gio + ' nếu bạn chưa nhập giờ hôm đó.';
      card.hidden = !supported || perm === 'denied' || on || Date.now() < Number(get(K.notifyHide) || 0);
      tg.disabled = ts.disabled = busy; $('hillNotifyGo').disabled = busy;
    }

    function loadScript(src) {
      return new Promise(function (res, rej) {
        var s = document.createElement('script');
        s.src = src; s.onload = res; s.onerror = function () { rej(new Error('Không tải được thư viện thông báo. Kiểm tra mạng rồi thử lại.')); };
        document.head.appendChild(s);
      });
    }
    function useFirebase(info) {                // tải thư viện (một lần) và trả về đối tượng messaging
      var ready = (window.firebase && window.firebase.messaging) ? Promise.resolve()
        : loadScript('vendor/firebase-app-compat.js').then(function () { return loadScript('vendor/firebase-messaging-compat.js'); });
      return ready.then(function () {
        var fb = window.firebase;
        if (!fb.apps.length) fb.initializeApp(info.cfg);
        if (fb.messaging.isSupported && !fb.messaging.isSupported()) { var e = new Error('x'); e.code = 'messaging/unsupported-browser'; throw e; }
        vapid = info.vapid;
        return fb.messaging();
      });
    }
    function fetchToken(m, reg) { return m.getToken({ vapidKey: vapid, serviceWorkerRegistration: reg }); }
    function getSub() {
      return navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription().then(function (s) { return { reg: reg, sub: s }; }); });
    }
    function register(tok) {
      set(K.fcmTok, tok); set(K.pushAt, Date.now());
      return call('pushSubscribe', { fcm: tok, ua: shortUa() });
    }

    function enable() {                         // gọi requestPermission ngay trong lúc bấm (iOS bắt buộc)
      var ask = Notification.permission === 'granted' ? Promise.resolve('granted') : Notification.requestPermission();
      var m = null;
      return Promise.resolve(ask).then(function (p) {
        if (p !== 'granted') throw new Error(p === 'denied' ? 'Bạn đã chặn thông báo.' : 'Bạn chưa cho phép thông báo.');
        return call('pushKey', {});
      }).then(function (j) {
        gio = j.gio || gio; set(K.pushGio, gio);
        return useFirebase(j);
      }).then(function (x) {
        m = x; return getSub();
      }).then(function (o) {                    // đăng ký cũ không do Firebase tạo thì bỏ đi, để Firebase tạo đăng ký đúng khoá
        return (o.sub && !get(K.fcmTok) ? o.sub.unsubscribe() : Promise.resolve()).then(function () { return fetchToken(m, o.reg); });
      }).then(function (tok) {
        if (!tok) throw new Error('Không lấy được mã thiết bị từ Firebase. Thử lại sau.');
        return register(tok);
      }).then(function () {
        hasSub = true; set(K.push, 1); msg = 'Đã bật. Bấm Gửi thử để kiểm tra ngay.';
      });
    }
    function disable() {
      var tok = get(K.fcmTok);
      return call('pushKey', {}).then(useFirebase).then(function (m) { return m.deleteToken(); })
        .then(null, function () { /* huỷ phía Firebase lỗi thì bỏ qua, vẫn gỡ ở máy chủ */ })
        .then(function () { return tok ? call('pushUnsubscribe', { fcm: tok }) : null; })
        .then(function () { hasSub = false; del(K.push); del(K.fcmTok); msg = 'Đã tắt nhắc nhở trên máy này.'; });
    }
    function test() {
      var tok = get(K.fcmTok);
      if (!tok) return Promise.reject(new Error('Máy này chưa đăng ký. Bấm Tắt rồi Bật lại.'));
      return call('pushTest', { fcm: tok }).then(function (j) {
        var r = (j.results && j.results[0]) || {};
        if (r.status >= 200 && r.status < 300) msg = 'Đã gửi (mã ' + r.status + '). Thông báo sẽ hiện sau vài giây.';
        else if (r.status === 404 || r.body === 'UNREGISTERED') { hasSub = false; del(K.push); del(K.fcmTok); msg = 'Đăng ký đã hết hạn. Bấm Bật lại.'; }
        else msg = 'Firebase trả lỗi ' + r.status + (r.body ? ' (' + r.body + ')' : '') + '. Chụp dòng này gửi cho người hỗ trợ.';
      });
    }
    function run(fn, startMsg) {
      if (busy) return;
      busy = true; msg = startMsg; refresh();
      fn().then(null, function (e) { msg = viMsg(e); }).then(function () { busy = false; refresh(); });
    }

    $('hillNotifyGo').onclick = function () { run(enable, 'Đang bật…'); };
    $('hillNotifyX').onclick = function () { set(K.notifyHide, Date.now() + 3 * DAY); refresh(); };
    $('hillPushToggle').onclick = function () {
      if (hasSub && Notification.permission === 'granted') run(disable, 'Đang tắt…'); else run(enable, 'Đang bật…');
    };
    $('hillPushTest').onclick = function () { run(test, 'Đang gửi thử…'); };

    /* Mỗi lần mở app: nếu đăng ký bị rơi (iPhone đôi khi vậy) hoặc đã quá 7 ngày thì lấy lại mã thiết bị và báo máy chủ.
       Còn bình thường thì không tải thư viện Firebase, không tốn mạng. */
    function resync() {
      if (!supported || Notification.permission !== 'granted' || !get(K.push) || !get(K.token) || !get(K.fcmTok)) return;
      getSub().then(function (o) {
        var dropped = !o.sub, stale = Date.now() - Number(get(K.pushAt) || 0) > 7 * DAY;
        if (!dropped && !stale) return null;
        return call('pushKey', {}).then(useFirebase).then(function (m) {
          return (dropped ? m.deleteToken().then(null, function () {}) : Promise.resolve()).then(function () { return fetchToken(m, o.reg); });
        }).then(function (tok) { return tok ? register(tok) : null; });
      }).then(function () { refresh(); }, function () {});
    }

    refresh();
    if (supported) setTimeout(resync, 4000);
  })();

  /* ---------- giao diện: bảng màu có sẵn + thanh chọn tông màu (lưu trên máy này) ---------- */
  (function () {
    var T = window.HILL_THEME, guide = $('v-guide');
    if (!T || !guide) return;
    var PRESETS = [
      { n: 'Tím–xanh', t: { m: 'hue', h: 233 } }, { n: 'Xanh biển', t: { m: 'hue', h: 205 } }, { n: 'Xanh lá', t: { m: 'hue', h: 150 } },
      { n: 'Hồng', t: { m: 'hue', h: 320 } }, { n: 'Hồng trắng', t: { m: 'pinkwhite' } },
      { n: 'Hoàng hôn', t: { m: 'hue', h: 20 } }, { n: 'Đen', t: { m: 'black' } }
    ];
    var box = document.createElement('section');
    box.className = 'card glass'; box.id = 'hillThemeBox';
    box.innerHTML = '<div class="tx"><b>Giao diện</b><small>Chọn màu nền cho app. Màu được nhớ trên máy này.</small></div>' +
      '<div class="swatches" id="hillSw"></div>' +
      '<div class="hue"><span>Tông màu</span><input type="range" id="hillHue" min="0" max="359" step="1" aria-label="Tông màu"></div>' +
      '<button class="ghost" id="hillThemeReset">Về mặc định</button>';
    guide.insertBefore(box, $('hillPushBox') || guide.querySelector('.verbox'));

    function swStyle(t) {
      if (t.m === 'pinkwhite') return 'linear-gradient(135deg,#ffe1ee,#ffd0e2 55%,#ffffff)';
      var p = t.m === 'black' ? T.BLACK : T.palette(t.h);
      return 'linear-gradient(135deg,' + T.hex(p.bg1) + ',' + T.hex(p.bg2) + ' 55%,' + T.hex(p.bg4) + ')';
    }
    var sw = $('hillSw');
    sw.innerHTML = PRESETS.map(function (p, i) {
      return '<button class="sw" data-i="' + i + '" aria-label="' + p.n + '"><span style="background:' + swStyle(p.t) + '"></span>' + p.n + '</button>';
    }).join('');
    function same(a, b) {
      if (!a || !b || a.m !== b.m) return false;
      if (a.m === 'black' || a.m === 'pinkwhite') return true;
      return Number(a.h) === Number(b.h);
    }
    function refresh() {
      var cur = T.get() || { m: 'hue', h: 233 };
      Array.prototype.forEach.call(sw.children, function (b, i) { b.classList.toggle('on', same(cur, PRESETS[i].t)); });
      $('hillHue').value = cur.m === 'hue' ? cur.h : 233;
      $('hillHue').disabled = cur.m === 'black' || cur.m === 'pinkwhite';
      $('hillThemeReset').hidden = !T.get();
    }
    sw.onclick = function (e) {
      var b = e.target.closest('.sw');
      if (!b) return;
      var t = PRESETS[Number(b.dataset.i)].t;
      T.set(t.m === 'hue' && t.h === 233 ? null : t);          // tím–xanh chính là mặc định
      refresh();
    };
    $('hillHue').oninput = function () { T.set({ m: 'hue', h: Number(this.value) }); refresh(); };
    $('hillThemeReset').onclick = function () { T.set(null); refresh(); };
    refresh();

    /* 26/11: app tự mặc áo hồng, tạm ẩn bảng chọn màu để khỏi hiểu nhầm là bị lỗi */
    if (window.HILL_BDAY && window.HILL_BDAY.on) {
      box.classList.add('bdayMode');
      var tx = box.querySelector('.tx');
      if (tx) tx.insertAdjacentHTML('afterend',
        '<div class="bdayNote">🎂 Hôm nay là sinh nhật em nên app tự mặc áo hồng. Bạn có thể chọn <b>Hồng trắng</b> ở trên để dùng màu này mỗi ngày; mai app sẽ trở lại màu bạn đã chọn.</div>');
    }
  })();

  /* ---------- qua nửa đêm: app mở xuyên đêm hoặc nằm nền thì tự cập nhật "hôm nay" ---------- */
  var lastDay = localIso();
  function checkDay() {
    var n = localIso();
    if (n === lastDay) return;
    var s = $('sheet');
    if (s && !s.hidden) return;                       // đang mở hộp nhập thì chờ, không làm gián đoạn
    lastDay = n;
    var b = document.querySelector('.js-reload');
    if (b) b.click();                                 // tải lại như bấm nút ⟳
  }
  setInterval(checkDay, 30000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') checkDay(); });

  /* ---------- khởi động ---------- */
  buildUi();
  paint();
  setTimeout(function () { hideSplash(true); }, 12000);   // phòng khi mạng treo: không để màn khởi động che mãi
  window.addEventListener('online', function () { flush(); });
  window.addEventListener('offline', function () { setOffline(true); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && queue().length) flush();
  });
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
  if ('serviceWorker' in navigator) {
    var swReg = null;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').then(function (reg) { swReg = reg; watchSw(reg); }, function (e) { console.warn('SW:', e); });
    });

    /* Có bản mới: hiện thanh "Cập nhật" chứ không tự tải lại. Service worker đã lưu sẵn bản mới,
       nên bấm Cập nhật là xong ngay. Bấm × (để sau) thì lần mở app kế tiếp tự là bản mới; nếu cứ để app mở,
       thanh sẽ nhắc lại khi bạn quay lại app sau hơn 1 giờ. */
    var pendingUpdate = false, dismissedAt = 0;
    function showUpdate() {
      pendingUpdate = true;
      if ($('hillUpd')) return;
      var s = $('sheet'), l = $('hillLock');
      if ((s && !s.hidden) || (l && !l.hidden)) { setTimeout(showUpdate, 2500); return; }     // đang nhập giờ thì chờ, không che nút
      document.body.insertAdjacentHTML('beforeend',
        '<div class="glass" id="hillUpd" role="alert"><div class="tx"><b>Có bản mới của app</b>' +
        '<small>Bấm Cập nhật để dùng bản mới nhất.</small></div>' +
        '<button class="primary" id="hillUpdGo">Cập nhật</button><button id="hillUpdX" aria-label="Để sau">×</button></div>');
      $('hillUpdGo').onclick = function () { this.disabled = true; this.textContent = 'Đang cập nhật…'; location.reload(); };
      $('hillUpdX').onclick = function () {
        dismissedAt = Date.now();
        var el = $('hillUpd'); if (el && el.parentNode) el.parentNode.removeChild(el);
      };
    }
    function watchSw(reg) {                    // sw.js đổi: trình duyệt tự cài bản mới, ta chỉ báo cho người dùng
      reg.addEventListener('updatefound', function () {
        var w = reg.installing;
        if (!w) return;
        w.addEventListener('statechange', function () {
          if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdate();   // lần cài đầu tiên (chưa có controller) thì không báo
        });
      });
    }
    navigator.serviceWorker.addEventListener('message', function (ev) {
      if (ev.data && ev.data.type === 'HILL_UPDATED') showUpdate();
    });
    /* Service worker ghi lại thời điểm nó lưu bản mới. Nếu thời điểm đó muộn hơn lúc trang này bắt đầu tải
       thì trang đang chạy là bản cũ. (Tin nhắn trực tiếp có thể đến quá sớm khi trang chưa kịp lắng nghe.) */
    var pageStart = performance.timeOrigin || (Date.now() - performance.now());
    function checkPending() {
      if (!window.caches || pendingUpdate) return;
      caches.open('hill-meta').then(function (c) { return c.match(new URL('__hill_update__', location.href).href); })
        .then(function (r) { return r ? r.text() : null; })
        .then(function (t) { if (t && Number(t) > pageStart) showUpdate(); }, function () {});
    }
    setTimeout(checkPending, 1500); setTimeout(checkPending, 5000);       // ngay sau khi vào app

    /* App cài trên điện thoại thường nằm nền rất lâu: mỗi lần quay lại (cách lần kiểm tra trước ≥ 5 phút) hỏi bản mới */
    var lastCheck = Date.now();
    function checkUpdate() {
      lastCheck = Date.now();
      ['index.html', 'pwa.js', 'config.js'].forEach(function (u) {
        fetch(u, { cache: 'no-cache' }).catch(function () {});            // đi qua service worker, nó tự so sánh với bản đã lưu
      });
      if (swReg) swReg.update().catch(function () {});                    // hỏi cả sw.js
      setTimeout(checkPending, 2000);
    }
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastCheck >= 300000) checkUpdate();
      if (pendingUpdate && !$('hillUpd') && Date.now() - dismissedAt > 3600000) showUpdate();
      else checkPending();   // đã bấm "để sau" thì nhắc lại sau 1 giờ
    });
    setInterval(checkUpdate, 30 * 60000);                                 // cửa sổ mở suốt cả ngày cũng tự hỏi bản mới
  }
})();
