(() => {
  'use strict';

  const DB_NAME = 'minnos-database';
  const DB_VERSION = 1;
  const EVENT_STORE = 'events';
  const PROFILE_STORE = 'profile';

  const state = {
    db: null,
    events: [],
    profile: null,
    activeView: 'today',
    activeSheet: null,
    editingEventId: null,
    deferredInstallPrompt: null,
    toastTimer: null,
    selectedHistoryDate: dateKey(new Date()),
    storageMode: 'indexeddb'
  };

  const el = {};

  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    cacheElements();
    bindEvents();
    try {
      state.db = await openDatabase();
    } catch (error) {
      state.storageMode = 'localstorage';
      state.db = null;
      console.warn('IndexedDB kullanılamadı; yerel depolama yedeği devreye alındı.', error);
    }
    await refreshData();
    initializeHistoryDate();
    renderAll();
    startTicker();
    registerServiceWorker();
    setupInstallPrompt();
  }

  function cacheElements() {
    const ids = [
      'mainContent', 'heroGreeting', 'babyNameHeading', 'babyAge', 'currentState', 'stateTitle', 'stateSubtitle',
      'profileShortcut', 'profileInitial', 'todayDateLabel', 'sleepAction', 'sleepActionTitle', 'sleepActionHint',
      'breastfeedingAction', 'breastfeedingActionTitle', 'breastfeedingActionHint', 'sleepTotal', 'feedTotal',
      'diaperTotal', 'waterTotal', 'timeline', 'historyDate', 'historySummary', 'historyTimeline', 'profileForm',
      'profileName', 'profileBirthDate', 'exportButton', 'importInput', 'resetButton', 'addPastEventButton',
      'sheetBackdrop', 'actionSheet', 'sheetKicker', 'sheetTitle', 'closeSheetButton', 'actionForm', 'toast',
      'installButton'
    ];
    ids.forEach((id) => { el[id] = document.getElementById(id); });
    el.views = [...document.querySelectorAll('.view')];
    el.navItems = [...document.querySelectorAll('[data-nav]')];
    el.actionButtons = [...document.querySelectorAll('[data-action]')];
  }

  function bindEvents() {
    el.navItems.forEach((button) => button.addEventListener('click', () => switchView(button.dataset.nav)));
    el.actionButtons.forEach((button) => button.addEventListener('click', () => handleQuickAction(button.dataset.action)));
    el.profileShortcut.addEventListener('click', () => switchView('settings'));
    el.closeSheetButton.addEventListener('click', closeSheet);
    el.sheetBackdrop.addEventListener('click', closeSheet);
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !el.actionSheet.hidden) closeSheet(); });
    el.actionForm.addEventListener('submit', handleSheetSubmit);
    el.timeline.addEventListener('click', handleTimelineClick);
    el.historyTimeline.addEventListener('click', handleTimelineClick);
    el.historyDate.addEventListener('change', () => {
      state.selectedHistoryDate = el.historyDate.value || dateKey(new Date());
      renderHistory();
    });
    el.profileForm.addEventListener('submit', saveProfileFromForm);
    el.exportButton.addEventListener('click', exportBackup);
    el.importInput.addEventListener('change', importBackup);
    el.resetButton.addEventListener('click', resetAllData);
    el.addPastEventButton.addEventListener('click', openPastEventChooser);
    el.installButton.addEventListener('click', triggerInstall);
  }

  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(EVENT_STORE)) {
          const store = db.createObjectStore(EVENT_STORE, { keyPath: 'id' });
          store.createIndex('timestamp', 'timestamp');
          store.createIndex('type', 'type');
        }
        if (!db.objectStoreNames.contains(PROFILE_STORE)) {
          db.createObjectStore(PROFILE_STORE, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => showToast('Uygulama veritabanı başka bir sekmede açık. Diğer Minnoş sekmelerini kapatın.');
    });
  }

  function transaction(storeName, mode, callback) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let result;
      try { result = callback(store); } catch (error) { reject(error); return; }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('İşlem iptal edildi.'));
    });
  }

  async function getAll(storeName) {
    if (state.storageMode === 'localstorage') return readLocalStore(storeName);
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(storeName, 'readonly');
      const request = tx.objectStore(storeName).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  }

  async function put(storeName, value) {
    if (state.storageMode === 'localstorage') {
      const records = readLocalStore(storeName);
      const index = records.findIndex((item) => item.id === value.id);
      if (index >= 0) records[index] = value; else records.push(value);
      writeLocalStore(storeName, records);
      return;
    }
    return transaction(storeName, 'readwrite', (store) => store.put(value));
  }

  async function remove(storeName, key) {
    if (state.storageMode === 'localstorage') {
      writeLocalStore(storeName, readLocalStore(storeName).filter((item) => item.id !== key));
      return;
    }
    return transaction(storeName, 'readwrite', (store) => store.delete(key));
  }

  async function clearStore(storeName) {
    if (state.storageMode === 'localstorage') {
      localStorage.removeItem(localStoreKey(storeName));
      return;
    }
    return transaction(storeName, 'readwrite', (store) => store.clear());
  }

  function localStoreKey(storeName) {
    return `minnos-${storeName}`;
  }

  function readLocalStore(storeName) {
    try {
      const parsed = JSON.parse(localStorage.getItem(localStoreKey(storeName)) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      console.warn('Yerel veri okunamadı.', error);
      return [];
    }
  }

  function writeLocalStore(storeName, records) {
    try {
      localStorage.setItem(localStoreKey(storeName), JSON.stringify(records));
    } catch (error) {
      throw new Error('Cihaz depolama alanına yazılamadı. Safari depolama izinlerini kontrol edin.');
    }
  }

  async function refreshData() {
    state.events = (await getAll(EVENT_STORE)).sort((a, b) => eventStart(b) - eventStart(a));
    const profiles = await getAll(PROFILE_STORE);
    state.profile = profiles.find((item) => item.id === 'baby') || null;
  }

  function initializeHistoryDate() {
    el.historyDate.max = dateKey(new Date());
    el.historyDate.value = state.selectedHistoryDate;
  }

  function renderAll() {
    renderProfile();
    renderToday();
    renderHistory();
    populateProfileForm();
  }

  function renderProfile() {
    const name = state.profile?.name?.trim() || 'Bebeğim';
    el.babyNameHeading.textContent = name;
    el.profileInitial.textContent = name.charAt(0).toLocaleUpperCase('tr-TR') || 'B';
    el.babyAge.textContent = state.profile?.birthDate ? formatAge(state.profile.birthDate) : 'Profil oluştur';
  }

  function populateProfileForm() {
    el.profileName.value = state.profile?.name || '';
    el.profileBirthDate.value = state.profile?.birthDate || '';
    el.profileBirthDate.max = dateKey(new Date());
  }

  function renderToday() {
    const now = new Date();
    el.todayDateLabel.textContent = capitalize(new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long' }).format(now));
    el.heroGreeting.textContent = greetingForHour(now.getHours());

    const activeSleep = getActiveEvent('sleep');
    const activeBreastfeeding = getActiveEvent('breastfeeding');
    const lastSleep = state.events.find((event) => event.type === 'sleep' && event.endedAt);

    if (activeSleep) {
      el.stateTitle.textContent = 'Şu anda uyuyor';
      el.stateSubtitle.textContent = `${formatDuration(Date.now() - new Date(activeSleep.startedAt).getTime())} oldu`;
      el.currentState.classList.add('sleeping');
      el.sleepActionTitle.textContent = 'Uyandı';
      el.sleepActionHint.textContent = formatDuration(Date.now() - new Date(activeSleep.startedAt).getTime());
    } else {
      el.stateTitle.textContent = 'Şu anda uyanık';
      if (lastSleep?.endedAt) {
        el.stateSubtitle.textContent = `${formatDuration(Date.now() - new Date(lastSleep.endedAt).getTime())} oldu`;
      } else {
        el.stateSubtitle.textContent = 'İlk uyku kaydını ekleyin';
      }
      el.currentState.classList.remove('sleeping');
      el.sleepActionTitle.textContent = 'Uyudu';
      el.sleepActionHint.textContent = 'Uyku başlat';
    }

    if (activeBreastfeeding) {
      el.breastfeedingActionTitle.textContent = 'Emzirme sürüyor';
      el.breastfeedingActionHint.textContent = formatDuration(Date.now() - new Date(activeBreastfeeding.startedAt).getTime());
    } else {
      el.breastfeedingActionTitle.textContent = 'Emzirme';
      el.breastfeedingActionHint.textContent = 'Süre tut';
    }

    const todayEvents = eventsForDate(dateKey(now));
    const summary = calculateSummary(todayEvents);
    el.sleepTotal.textContent = formatDuration(summary.sleepMs);
    el.feedTotal.textContent = String(summary.feedCount);
    el.diaperTotal.textContent = String(summary.diaperCount);
    el.waterTotal.textContent = `${summary.waterMl} ml`;
    renderTimeline(el.timeline, todayEvents, true);
  }

  function renderHistory() {
    const events = eventsForDate(state.selectedHistoryDate);
    const summary = calculateSummary(events);
    el.historySummary.innerHTML = [
      summaryCardMarkup('☾', 'sleep-tone', formatDuration(summary.sleepMs), 'Toplam uyku'),
      summaryCardMarkup('♡', 'feed-tone', String(summary.feedCount), 'Beslenme'),
      summaryCardMarkup('◌', 'diaper-tone', String(summary.diaperCount), 'Bez değişimi'),
      summaryCardMarkup('♢', 'water-tone', `${summary.waterMl} ml`, 'İçilen su')
    ].join('');
    renderTimeline(el.historyTimeline, events, false);
  }

  function summaryCardMarkup(icon, tone, value, label) {
    return `<article class="summary-card"><span class="summary-icon ${tone}" aria-hidden="true">${icon}</span><div><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></div></article>`;
  }

  function renderTimeline(container, events, isToday) {
    if (!events.length) {
      container.innerHTML = `<div class="empty-state"><span class="empty-flower" aria-hidden="true">✿</span><h3>${isToday ? 'Bugün henüz kayıt yok' : 'Bu tarihte kayıt yok'}</h3><p>${isToday ? 'İlk kaydı hızlı işlem butonlarından ekleyebilirsiniz.' : 'Başka bir tarih seçebilir veya geçmiş kayıt ekleyebilirsiniz.'}</p></div>`;
      return;
    }

    container.innerHTML = events.map((event) => {
      const detail = describeEvent(event);
      return `<article class="timeline-item" data-event-id="${escapeHtml(event.id)}">
        <span class="timeline-icon" aria-hidden="true">${detail.icon}</span>
        <div class="timeline-copy">
          <div class="timeline-title-row"><span class="timeline-time">${formatTime(new Date(eventStart(event)))}</span><strong>${escapeHtml(detail.title)}</strong></div>
          <p>${escapeHtml(detail.subtitle)}</p>
        </div>
        <button class="item-menu-button" type="button" data-edit-event="${escapeHtml(event.id)}" aria-label="Kaydı düzenle">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>
        </button>
      </article>`;
    }).join('');
  }

  function calculateSummary(events) {
    let sleepMs = 0;
    let feedCount = 0;
    let diaperCount = 0;
    let waterMl = 0;
    const now = Date.now();

    events.forEach((event) => {
      if (event.type === 'sleep') {
        const start = new Date(event.startedAt).getTime();
        const end = event.endedAt ? new Date(event.endedAt).getTime() : now;
        if (Number.isFinite(start) && Number.isFinite(end) && end > start) sleepMs += end - start;
      }
      if (['breastfeeding', 'bottle', 'meal'].includes(event.type)) feedCount += 1;
      if (event.type === 'diaper') diaperCount += 1;
      if (event.type === 'water') waterMl += Number(event.amountMl) || 0;
    });

    return { sleepMs, feedCount, diaperCount, waterMl };
  }

  function eventsForDate(key) {
    return state.events.filter((event) => {
      const start = new Date(eventStart(event));
      return dateKey(start) === key;
    }).sort((a, b) => eventStart(b) - eventStart(a));
  }

  function getActiveEvent(type) {
    return state.events.find((event) => event.type === type && !event.endedAt) || null;
  }

  function describeEvent(event) {
    switch (event.type) {
      case 'sleep': {
        const active = !event.endedAt;
        const duration = formatDuration((active ? Date.now() : new Date(event.endedAt).getTime()) - new Date(event.startedAt).getTime());
        return { icon: '☾', title: active ? 'Uyku devam ediyor' : 'Uyku', subtitle: `${duration}${event.note ? ` · ${event.note}` : ''}` };
      }
      case 'breastfeeding': {
        const active = !event.endedAt;
        const duration = formatDuration((active ? Date.now() : new Date(event.endedAt).getTime()) - new Date(event.startedAt).getTime());
        const side = sideLabel(event.side);
        return { icon: '♡', title: active ? 'Emzirme devam ediyor' : 'Emzirme', subtitle: `${side} · ${duration}${event.note ? ` · ${event.note}` : ''}` };
      }
      case 'diaper':
        return { icon: '◌', title: 'Bez değişimi', subtitle: `${diaperLabel(event.diaperType)}${event.amount ? ` · ${amountLabel(event.amount)}` : ''}${event.note ? ` · ${event.note}` : ''}` };
      case 'bottle':
        return { icon: '⌁', title: milkTypeLabel(event.milkType), subtitle: `${Number(event.amountMl) || 0} ml${event.note ? ` · ${event.note}` : ''}` };
      case 'meal':
        return { icon: '♨', title: event.mealName || 'Yemek', subtitle: `${mealAmountLabel(event.mealAmount)}${event.note ? ` · ${event.note}` : ''}` };
      case 'water':
        return { icon: '♢', title: 'Su', subtitle: `${Number(event.amountMl) || 0} ml${event.note ? ` · ${event.note}` : ''}` };
      case 'note':
        return { icon: '✎', title: 'Not', subtitle: event.text || 'Not eklendi' };
      default:
        return { icon: '✿', title: 'Kayıt', subtitle: event.note || '' };
    }
  }

  function switchView(view) {
    if (!['today', 'history', 'settings'].includes(view)) return;
    state.activeView = view;
    el.views.forEach((section) => {
      const active = section.dataset.view === view;
      section.hidden = !active;
      section.classList.toggle('active', active);
    });
    el.navItems.forEach((button) => {
      const active = button.dataset.nav === view;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (view === 'history') renderHistory();
    if (view === 'settings') populateProfileForm();
  }

  function handleQuickAction(action) {
    if (action === 'sleep') {
      const active = getActiveEvent('sleep');
      if (active) openStopTimerSheet('sleep', active); else openStartSleepSheet();
      return;
    }
    if (action === 'breastfeeding') {
      const active = getActiveEvent('breastfeeding');
      if (active) openStopTimerSheet('breastfeeding', active); else openBreastfeedingSheet();
      return;
    }
    if (action === 'diaper') openDiaperSheet();
    if (action === 'bottle') openBottleSheet();
    if (action === 'meal') openMealSheet();
    if (action === 'water') openWaterSheet();
    if (action === 'note') openNoteSheet();
  }

  function openStartSleepSheet(prefill = {}) {
    openSheet('sleep-start', 'Uyku', 'Uyku başladı', `
      ${dateTimeField('startedAt', 'Başlangıç zamanı', prefill.startedAt || localDateTimeValue(new Date()), true)}
      ${textAreaField('note', 'Not (isteğe bağlı)', prefill.note || '', 'Örn. Beşikte, arabada...')}
      <button class="sheet-submit" type="submit">Uykuyu başlat</button>
    `);
  }

  function openBreastfeedingSheet(prefill = {}) {
    openSheet('breastfeeding-start', 'Beslenme', 'Emzirme başladı', `
      <div class="field"><span>Taraf</span>${segmented('side', [
        ['left', 'Sol'], ['right', 'Sağ'], ['both', 'İki taraf']
      ], prefill.side || 'left', 3)}</div>
      ${dateTimeField('startedAt', 'Başlangıç zamanı', prefill.startedAt || localDateTimeValue(new Date()), true)}
      ${textAreaField('note', 'Not (isteğe bağlı)', prefill.note || '', 'Örn. Uyuyakaldı...')}
      <button class="sheet-submit" type="submit">Emzirmeyi başlat</button>
    `);
  }

  function openStopTimerSheet(type, event) {
    const isSleep = type === 'sleep';
    const title = isSleep ? 'Uyku sürüyor' : 'Emzirme sürüyor';
    const started = new Date(event.startedAt);
    openSheet(`${type}-stop`, isSleep ? 'Uyku' : 'Beslenme', title, `
      <div class="timer-display"><strong data-live-timer="${escapeHtml(event.startedAt)}">${formatClockDuration(Date.now() - started.getTime())}</strong><span>${formatTime(started)} tarihinde başladı</span></div>
      ${!isSleep ? `<div class="field"><span>Taraf</span>${segmented('side', [['left','Sol'],['right','Sağ'],['both','İki taraf']], event.side || 'left', 3)}</div>` : ''}
      ${dateTimeField('endedAt', isSleep ? 'Uyanma zamanı' : 'Bitiş zamanı', localDateTimeValue(new Date()), true)}
      ${textAreaField('note', 'Not (isteğe bağlı)', event.note || '', '')}
      <button class="sheet-submit" type="submit">${isSleep ? 'Uyandı olarak kaydet' : 'Emzirmeyi bitir'}</button>
      <button class="sheet-danger" type="button" data-cancel-active="${escapeHtml(event.id)}">Yanlışlıkla başlattım, sil</button>
    `, event.id);
    const cancelButton = el.actionForm.querySelector('[data-cancel-active]');
    cancelButton?.addEventListener('click', async () => {
      if (!confirm('Bu aktif kaydı tamamen silmek istiyor musunuz?')) return;
      await remove(EVENT_STORE, event.id);
      await afterMutation('Aktif kayıt silindi.');
    });
  }

  function openDiaperSheet(prefill = {}) {
    openSheet('diaper', 'Bakım', 'Bez değişimi', `
      <div class="field"><span>Bez durumu</span>${segmented('diaperType', [
        ['pee', 'Çiş'], ['poop', 'Kaka'], ['both', 'Çiş + kaka'], ['dry', 'Kuru']
      ], prefill.diaperType || 'pee', 2)}</div>
      <div class="field"><span>Miktar</span>${segmented('amount', [['small','Az'],['normal','Normal'],['large','Çok']], prefill.amount || 'normal', 3)}</div>
      ${dateTimeField('timestamp', 'Değiştirme zamanı', prefill.timestamp || localDateTimeValue(new Date()), true)}
      ${textAreaField('note', 'Not (isteğe bağlı)', prefill.note || '', 'Renk, kıvam veya başka bir not...')}
      <button class="sheet-submit" type="submit">Bezi kaydet</button>
    `, prefill.id || null);
  }

  function openBottleSheet(prefill = {}) {
    openSheet('bottle', 'Beslenme', 'Süt kaydı', `
      <div class="field"><span>Süt türü</span>${segmented('milkType', [
        ['breastmilk','Anne sütü'], ['formula','Mama'], ['mixed','Karışık']
      ], prefill.milkType || 'breastmilk', 3)}</div>
      ${numberField('amountMl', 'Miktar (ml)', prefill.amountMl ?? 60, 1, 500, true)}
      ${dateTimeField('timestamp', 'İçtiği zaman', prefill.timestamp || localDateTimeValue(new Date()), true)}
      ${textAreaField('note', 'Not (isteğe bağlı)', prefill.note || '', 'Örn. Bardakla içti...')}
      <button class="sheet-submit" type="submit">Sütü kaydet</button>
    `, prefill.id || null);
  }

  function openMealSheet(prefill = {}) {
    openSheet('meal', 'Beslenme', 'Yemek kaydı', `
      ${textField('mealName', 'Yemek / besin', prefill.mealName || '', 'Örn. Yoğurt ve muz', true)}
      <div class="field"><span>Ne kadar yedi?</span>${segmented('mealAmount', [
        ['taste','Tadımlık'], ['little','Az'], ['medium','Orta'], ['good','İyi']
      ], prefill.mealAmount || 'medium', 2)}</div>
      ${dateTimeField('timestamp', 'Yediği zaman', prefill.timestamp || localDateTimeValue(new Date()), true)}
      ${textAreaField('note', 'Not (isteğe bağlı)', prefill.note || '', 'Yeni besin, reaksiyon veya başka bir not...')}
      <button class="sheet-submit" type="submit">Yemeği kaydet</button>
    `, prefill.id || null);
  }

  function openWaterSheet(prefill = {}) {
    openSheet('water', 'Beslenme', 'Su kaydı', `
      ${numberField('amountMl', 'Tahmini miktar (ml)', prefill.amountMl ?? 30, 1, 1000, true)}
      ${dateTimeField('timestamp', 'İçtiği zaman', prefill.timestamp || localDateTimeValue(new Date()), true)}
      ${textAreaField('note', 'Not (isteğe bağlı)', prefill.note || '', 'Örn. Bardakla içti...')}
      <button class="sheet-submit" type="submit">Suyu kaydet</button>
    `, prefill.id || null);
  }

  function openNoteSheet(prefill = {}) {
    openSheet('note', 'Günlük', 'Not ekle', `
      ${textAreaField('text', 'Notunuz', prefill.text || '', 'Ateş, huzursuzluk, ilaç veya hatırlamak istediğiniz başka bir bilgi...', true)}
      ${dateTimeField('timestamp', 'Kayıt zamanı', prefill.timestamp || localDateTimeValue(new Date()), true)}
      <button class="sheet-submit" type="submit">Notu kaydet</button>
    `, prefill.id || null);
  }

  function openPastEventChooser() {
    openSheet('past-chooser', 'Geçmiş kayıt', 'Ne eklemek istiyorsunuz?', `
      <p class="helper-text">Kayıt türünü seçtikten sonra geçmiş tarih ve saati belirleyebilirsiniz.</p>
      <div class="segmented" style="--columns:2">
        ${pastChoiceButton('sleep', 'Uyku')}
        ${pastChoiceButton('breastfeeding', 'Emzirme')}
        ${pastChoiceButton('diaper', 'Bez')}
        ${pastChoiceButton('bottle', 'Süt')}
        ${pastChoiceButton('meal', 'Yemek')}
        ${pastChoiceButton('water', 'Su')}
      </div>
    `);
    el.actionForm.querySelectorAll('[data-past-choice]').forEach((button) => {
      button.addEventListener('click', () => openPastEntryForm(button.dataset.pastChoice));
    });
  }

  function pastChoiceButton(type, label) {
    return `<button class="sheet-secondary" type="button" data-past-choice="${type}">${label}</button>`;
  }

  function openPastEntryForm(type) {
    const yesterday = new Date(Date.now() - 60 * 60 * 1000);
    if (type === 'sleep') {
      const end = new Date();
      openSheet('sleep-complete', 'Geçmiş kayıt', 'Uyku kaydı', `
        ${dateTimeField('startedAt', 'Uyuduğu zaman', localDateTimeValue(yesterday), true)}
        ${dateTimeField('endedAt', 'Uyandığı zaman', localDateTimeValue(end), true)}
        ${textAreaField('note', 'Not (isteğe bağlı)', '', '')}
        <button class="sheet-submit" type="submit">Uykuyu kaydet</button>
      `);
      return;
    }
    if (type === 'breastfeeding') {
      openSheet('breastfeeding-complete', 'Geçmiş kayıt', 'Emzirme kaydı', `
        <div class="field"><span>Taraf</span>${segmented('side', [['left','Sol'],['right','Sağ'],['both','İki taraf']], 'left', 3)}</div>
        ${dateTimeField('startedAt', 'Başlangıç', localDateTimeValue(yesterday), true)}
        ${dateTimeField('endedAt', 'Bitiş', localDateTimeValue(new Date()), true)}
        ${textAreaField('note', 'Not (isteğe bağlı)', '', '')}
        <button class="sheet-submit" type="submit">Emzirmeyi kaydet</button>
      `);
      return;
    }
    const prefill = { timestamp: localDateTimeValue(yesterday) };
    if (type === 'diaper') openDiaperSheet(prefill);
    if (type === 'bottle') openBottleSheet(prefill);
    if (type === 'meal') openMealSheet(prefill);
    if (type === 'water') openWaterSheet(prefill);
  }

  function openSheet(kind, kicker, title, bodyHtml, editingId = null) {
    state.activeSheet = kind;
    state.editingEventId = editingId;
    el.sheetKicker.textContent = kicker;
    el.sheetTitle.textContent = title;
    el.actionForm.innerHTML = bodyHtml;
    el.sheetBackdrop.hidden = false;
    el.actionSheet.hidden = false;
    document.body.style.overflow = 'hidden';
    setTimeout(() => el.actionForm.querySelector('input:not([type=radio]), textarea, select')?.focus({ preventScroll: true }), 80);
  }

  function closeSheet() {
    state.activeSheet = null;
    state.editingEventId = null;
    el.sheetBackdrop.hidden = true;
    el.actionSheet.hidden = true;
    el.actionForm.innerHTML = '';
    document.body.style.overflow = '';
  }

  async function handleSheetSubmit(event) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(el.actionForm).entries());
    const nowIso = new Date().toISOString();
    let record;

    try {
      switch (state.activeSheet) {
        case 'sleep-start':
          record = makeEvent('sleep', { startedAt: toIso(data.startedAt, true), endedAt: null, note: clean(data.note) });
          break;
        case 'sleep-stop': {
          record = findEditingEvent();
          if (!record) throw new Error('Aktif uyku kaydı bulunamadı.');
          const end = toIso(data.endedAt, true);
          validateEndAfterStart(record.startedAt, end);
          record = { ...record, endedAt: end, note: clean(data.note), updatedAt: nowIso };
          break;
        }
        case 'sleep-complete': {
          const start = toIso(data.startedAt, true); const end = toIso(data.endedAt, true);
          validateEndAfterStart(start, end);
          record = makeEvent('sleep', { startedAt: start, endedAt: end, note: clean(data.note) });
          break;
        }
        case 'breastfeeding-start':
          record = makeEvent('breastfeeding', { startedAt: toIso(data.startedAt, true), endedAt: null, side: data.side, note: clean(data.note) });
          break;
        case 'breastfeeding-stop': {
          record = findEditingEvent();
          if (!record) throw new Error('Aktif emzirme kaydı bulunamadı.');
          const end = toIso(data.endedAt, true);
          validateEndAfterStart(record.startedAt, end);
          record = { ...record, endedAt: end, side: data.side || record.side, note: clean(data.note), updatedAt: nowIso };
          break;
        }
        case 'breastfeeding-complete': {
          const start = toIso(data.startedAt, true); const end = toIso(data.endedAt, true);
          validateEndAfterStart(start, end);
          record = makeEvent('breastfeeding', { startedAt: start, endedAt: end, side: data.side, note: clean(data.note) });
          break;
        }
        case 'diaper':
          record = mergeOrCreate('diaper', { timestamp: toIso(data.timestamp, true), diaperType: data.diaperType, amount: data.amount, note: clean(data.note) });
          break;
        case 'bottle':
          record = mergeOrCreate('bottle', { timestamp: toIso(data.timestamp, true), milkType: data.milkType, amountMl: positiveNumber(data.amountMl, 'Miktar'), note: clean(data.note) });
          break;
        case 'meal':
          record = mergeOrCreate('meal', { timestamp: toIso(data.timestamp, true), mealName: cleanRequired(data.mealName, 'Yemek adı'), mealAmount: data.mealAmount, note: clean(data.note) });
          break;
        case 'water':
          record = mergeOrCreate('water', { timestamp: toIso(data.timestamp, true), amountMl: positiveNumber(data.amountMl, 'Miktar'), note: clean(data.note) });
          break;
        case 'note':
          record = mergeOrCreate('note', { timestamp: toIso(data.timestamp, true), text: cleanRequired(data.text, 'Not') });
          break;
        case 'edit-sleep': {
          const start = toIso(data.startedAt, true); const end = data.endedAt ? toIso(data.endedAt, true) : null;
          if (end) validateEndAfterStart(start, end);
          record = { ...findEditingEventOrThrow(), startedAt: start, endedAt: end, note: clean(data.note), updatedAt: nowIso };
          break;
        }
        case 'edit-breastfeeding': {
          const start = toIso(data.startedAt, true); const end = data.endedAt ? toIso(data.endedAt, true) : null;
          if (end) validateEndAfterStart(start, end);
          record = { ...findEditingEventOrThrow(), startedAt: start, endedAt: end, side: data.side, note: clean(data.note), updatedAt: nowIso };
          break;
        }
        default:
          throw new Error('Kayıt türü tanınmadı.');
      }

      await put(EVENT_STORE, record);
      await afterMutation(state.editingEventId ? 'Kayıt güncellendi.' : 'Kayıt eklendi.');
    } catch (error) {
      showToast(error.message || 'Kayıt sırasında bir hata oluştu.');
    }
  }

  function mergeOrCreate(type, fields) {
    const existing = state.editingEventId ? findEditingEventOrThrow() : null;
    if (existing) return { ...existing, ...fields, type, updatedAt: new Date().toISOString() };
    return makeEvent(type, fields);
  }

  function makeEvent(type, fields) {
    const now = new Date().toISOString();
    return { id: cryptoRandomId(), type, ...fields, createdAt: now, updatedAt: now };
  }

  function findEditingEvent() {
    return state.events.find((item) => item.id === state.editingEventId) || null;
  }

  function findEditingEventOrThrow() {
    const item = findEditingEvent();
    if (!item) throw new Error('Düzenlenecek kayıt bulunamadı.');
    return item;
  }

  async function afterMutation(message) {
    closeSheet();
    await refreshData();
    renderAll();
    showToast(message);
  }

  function handleTimelineClick(event) {
    const button = event.target.closest('[data-edit-event]');
    if (!button) return;
    const record = state.events.find((item) => item.id === button.dataset.editEvent);
    if (record) openEditSheet(record);
  }

  function openEditSheet(record) {
    const commonDelete = `<button class="sheet-danger" type="button" data-delete-event="${escapeHtml(record.id)}">Kaydı sil</button>`;
    if (record.type === 'sleep') {
      openSheet('edit-sleep', 'Düzenle', 'Uyku kaydı', `
        ${dateTimeField('startedAt', 'Uyuduğu zaman', localDateTimeValue(new Date(record.startedAt)), true)}
        ${dateTimeField('endedAt', 'Uyandığı zaman', record.endedAt ? localDateTimeValue(new Date(record.endedAt)) : '', false)}
        <p class="helper-text">Bitiş zamanı boş bırakılırsa uyku aktif kabul edilir.</p>
        ${textAreaField('note', 'Not', record.note || '', '')}
        <button class="sheet-submit" type="submit">Değişiklikleri kaydet</button>${commonDelete}
      `, record.id);
    } else if (record.type === 'breastfeeding') {
      openSheet('edit-breastfeeding', 'Düzenle', 'Emzirme kaydı', `
        <div class="field"><span>Taraf</span>${segmented('side', [['left','Sol'],['right','Sağ'],['both','İki taraf']], record.side || 'left', 3)}</div>
        ${dateTimeField('startedAt', 'Başlangıç', localDateTimeValue(new Date(record.startedAt)), true)}
        ${dateTimeField('endedAt', 'Bitiş', record.endedAt ? localDateTimeValue(new Date(record.endedAt)) : '', false)}
        <p class="helper-text">Bitiş zamanı boş bırakılırsa emzirme aktif kabul edilir.</p>
        ${textAreaField('note', 'Not', record.note || '', '')}
        <button class="sheet-submit" type="submit">Değişiklikleri kaydet</button>${commonDelete}
      `, record.id);
    } else if (record.type === 'diaper') {
      openDiaperSheet({ ...record, timestamp: localDateTimeValue(new Date(record.timestamp)) });
      appendDeleteButton(record.id);
    } else if (record.type === 'bottle') {
      openBottleSheet({ ...record, timestamp: localDateTimeValue(new Date(record.timestamp)) });
      appendDeleteButton(record.id);
    } else if (record.type === 'meal') {
      openMealSheet({ ...record, timestamp: localDateTimeValue(new Date(record.timestamp)) });
      appendDeleteButton(record.id);
    } else if (record.type === 'water') {
      openWaterSheet({ ...record, timestamp: localDateTimeValue(new Date(record.timestamp)) });
      appendDeleteButton(record.id);
    } else if (record.type === 'note') {
      openNoteSheet({ ...record, timestamp: localDateTimeValue(new Date(record.timestamp)) });
      appendDeleteButton(record.id);
    }
    bindDeleteButton();
  }

  function appendDeleteButton(id) {
    el.actionForm.insertAdjacentHTML('beforeend', `<button class="sheet-danger" type="button" data-delete-event="${escapeHtml(id)}">Kaydı sil</button>`);
  }

  function bindDeleteButton() {
    const button = el.actionForm.querySelector('[data-delete-event]');
    button?.addEventListener('click', async () => {
      if (!confirm('Bu kaydı silmek istiyor musunuz?')) return;
      await remove(EVENT_STORE, button.dataset.deleteEvent);
      await afterMutation('Kayıt silindi.');
    });
  }

  async function saveProfileFromForm(event) {
    event.preventDefault();
    const name = cleanRequired(el.profileName.value, 'Bebek adı');
    const birthDate = el.profileBirthDate.value;
    if (!birthDate) { showToast('Doğum tarihini seçin.'); return; }
    if (new Date(`${birthDate}T00:00:00`) > new Date()) { showToast('Doğum tarihi gelecekte olamaz.'); return; }
    const profile = { id: 'baby', name, birthDate, updatedAt: new Date().toISOString() };
    await put(PROFILE_STORE, profile);
    await refreshData();
    renderAll();
    showToast('Profil kaydedildi.');
    switchView('today');
  }

  async function exportBackup() {
    const payload = {
      app: 'Minnoş', version: 1, exportedAt: new Date().toISOString(), profile: state.profile, events: state.events
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `minnos-yedek-${dateKey(new Date())}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Yedek dosyası hazırlandı.');
  }

  async function importBackup(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      if (payload.app !== 'Minnoş' || !Array.isArray(payload.events)) throw new Error('Bu dosya geçerli bir Minnoş yedeği değil.');
      if (!confirm(`Yedekte ${payload.events.length} kayıt var. Mevcut kayıtların üzerine eklensin mi?`)) return;
      if (payload.profile?.id === 'baby') await put(PROFILE_STORE, payload.profile);
      for (const record of payload.events) {
        if (record?.id && record?.type) await put(EVENT_STORE, record);
      }
      await refreshData();
      renderAll();
      showToast('Yedek başarıyla yüklendi.');
    } catch (error) {
      showToast(error.message || 'Yedek dosyası okunamadı.');
    }
  }

  async function resetAllData() {
    const first = confirm('Tüm profil ve günlük kayıtları kalıcı olarak silinecek. Devam edilsin mi?');
    if (!first) return;
    const second = confirm('Bu işlem geri alınamaz. Son kez onaylıyor musunuz?');
    if (!second) return;
    await clearStore(EVENT_STORE);
    await clearStore(PROFILE_STORE);
    await refreshData();
    renderAll();
    showToast('Tüm veriler silindi.');
    switchView('today');
  }

  function startTicker() {
    let tick = 0;
    setInterval(() => {
      tick += 1;
      const hasActiveTimer = Boolean(getActiveEvent('sleep') || getActiveEvent('breastfeeding'));
      if (state.activeView === 'today' && (hasActiveTimer || tick % 30 === 0)) renderToday();
      document.querySelectorAll('[data-live-timer]').forEach((node) => {
        const start = new Date(node.dataset.liveTimer).getTime();
        if (Number.isFinite(start)) node.textContent = formatClockDuration(Date.now() - start);
      });
    }, 1000);
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      window.addEventListener('load', () => navigator.serviceWorker.register('./service-worker.js').catch(() => {}));
    }
  }

  function setupInstallPrompt() {
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      state.deferredInstallPrompt = event;
      el.installButton.classList.remove('hidden');
    });
    window.addEventListener('appinstalled', () => {
      state.deferredInstallPrompt = null;
      el.installButton.classList.add('hidden');
      showToast('Minnoş ana ekrana eklendi.');
    });
  }

  async function triggerInstall() {
    if (!state.deferredInstallPrompt) {
      showToast('iPhone’da Safari Paylaş menüsünden “Ana Ekrana Ekle” seçeneğini kullanın.');
      return;
    }
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    el.installButton.classList.add('hidden');
  }

  function dateTimeField(name, label, value, required) {
    return `<label class="field"><span>${escapeHtml(label)}</span><input name="${escapeHtml(name)}" type="datetime-local" value="${escapeHtml(value)}" ${required ? 'required' : ''}></label>`;
  }

  function textField(name, label, value, placeholder, required) {
    return `<label class="field"><span>${escapeHtml(label)}</span><input name="${escapeHtml(name)}" type="text" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" maxlength="120" ${required ? 'required' : ''}></label>`;
  }

  function textAreaField(name, label, value, placeholder, required = false) {
    return `<label class="field"><span>${escapeHtml(label)}</span><textarea name="${escapeHtml(name)}" placeholder="${escapeHtml(placeholder)}" maxlength="500" ${required ? 'required' : ''}>${escapeHtml(value)}</textarea></label>`;
  }

  function numberField(name, label, value, min, max, required) {
    return `<label class="field"><span>${escapeHtml(label)}</span><input name="${escapeHtml(name)}" type="number" inputmode="numeric" value="${escapeHtml(String(value))}" min="${min}" max="${max}" step="1" ${required ? 'required' : ''}></label>`;
  }

  function segmented(name, choices, selected, columns) {
    return `<div class="segmented" style="--columns:${columns}">${choices.map(([value, label]) => `<label><input type="radio" name="${escapeHtml(name)}" value="${escapeHtml(value)}" ${value === selected ? 'checked' : ''} required><span>${escapeHtml(label)}</span></label>`).join('')}</div>`;
  }

  function greetingForHour(hour) {
    if (hour < 6) return 'Gece takibi';
    if (hour < 12) return 'Günaydın';
    if (hour < 18) return 'Günün minik özeti';
    return 'İyi akşamlar';
  }

  function formatAge(birthDate) {
    const birth = new Date(`${birthDate}T00:00:00`);
    if (Number.isNaN(birth.getTime())) return 'Yaş bilgisi yok';
    const today = new Date();
    let months = (today.getFullYear() - birth.getFullYear()) * 12 + (today.getMonth() - birth.getMonth());
    if (today.getDate() < birth.getDate()) months -= 1;
    months = Math.max(0, months);
    if (months < 1) {
      const days = Math.max(0, Math.floor((startOfDay(today) - startOfDay(birth)) / 86400000));
      return `${days} günlük`;
    }
    if (months < 24) return `${months} aylık`;
    const years = Math.floor(months / 12);
    const remain = months % 12;
    return remain ? `${years} yaş ${remain} ay` : `${years} yaşında`;
  }

  function formatDuration(milliseconds) {
    const totalMinutes = Math.max(0, Math.floor((Number(milliseconds) || 0) / 60000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours === 0) return `${minutes} dk.`;
    if (minutes === 0) return `${hours} sa.`;
    return `${hours} sa. ${minutes} dk.`;
  }

  function formatClockDuration(milliseconds) {
    const totalSeconds = Math.max(0, Math.floor((Number(milliseconds) || 0) / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return [hours, minutes, seconds].map((part) => String(part).padStart(2, '0')).join(':');
  }

  function formatTime(date) {
    return new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
  }

  function localDateTimeValue(date) {
    const d = new Date(date);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function toIso(value, preferExactNow = false) {
    if (!value) throw new Error('Tarih ve saat alanı boş bırakılamaz.');
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) throw new Error('Geçerli bir tarih ve saat seçin.');
    const now = new Date();
    if (preferExactNow && sameLocalMinute(date, now)) return now.toISOString();
    if (date.getTime() > now.getTime() + 5 * 60000) throw new Error('Kayıt zamanı gelecekte olamaz.');
    return date.toISOString();
  }

  function sameLocalMinute(a, b) {
    return a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate() &&
      a.getHours() === b.getHours() &&
      a.getMinutes() === b.getMinutes();
  }

  function validateEndAfterStart(start, end) {
    if (new Date(end).getTime() <= new Date(start).getTime()) throw new Error('Bitiş zamanı başlangıçtan sonra olmalıdır.');
  }

  function eventStart(event) {
    return new Date(event.startedAt || event.timestamp || event.createdAt).getTime();
  }

  function dateKey(date) {
    const d = new Date(date);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function startOfDay(date) {
    const d = new Date(date);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  function sideLabel(side) {
    return ({ left: 'Sol meme', right: 'Sağ meme', both: 'İki taraf' })[side] || 'Taraf belirtilmedi';
  }

  function diaperLabel(type) {
    return ({ pee: 'Çiş', poop: 'Kaka', both: 'Çiş ve kaka', dry: 'Kuru bez' })[type] || 'Bez';
  }

  function amountLabel(amount) {
    return ({ small: 'Az', normal: 'Normal', large: 'Çok' })[amount] || '';
  }

  function milkTypeLabel(type) {
    return ({ breastmilk: 'Anne sütü', formula: 'Formül mama', mixed: 'Karışık süt' })[type] || 'Süt';
  }

  function mealAmountLabel(amount) {
    return ({ taste: 'Tadımlık', little: 'Az yedi', medium: 'Orta miktar', good: 'İyi yedi' })[amount] || 'Miktar belirtilmedi';
  }

  function positiveNumber(value, label) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) throw new Error(`${label} sıfırdan büyük olmalıdır.`);
    return Math.round(number);
  }

  function clean(value) {
    return String(value || '').trim();
  }

  function cleanRequired(value, label) {
    const result = clean(value);
    if (!result) throw new Error(`${label} boş bırakılamaz.`);
    return result;
  }

  function capitalize(value) {
    return value ? value.charAt(0).toLocaleUpperCase('tr-TR') + value.slice(1) : value;
  }

  function cryptoRandomId() {
    if (crypto?.randomUUID) return crypto.randomUUID();
    return `m-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
  }

  function showToast(message) {
    clearTimeout(state.toastTimer);
    el.toast.textContent = message;
    el.toast.hidden = false;
    state.toastTimer = setTimeout(() => { el.toast.hidden = true; }, 3200);
  }
})();
