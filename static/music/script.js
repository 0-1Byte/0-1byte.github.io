(() => {
  "use strict";

  const MUSIC_BASE = "/music/";
  const DATA_VERSION = "10";       // songs.json 有更新时改这个数字即可破缓存
  const MOMENTS_VERSION = "1";
  const WIDTHS = [240, 320, 480];  // 与 optimize_music_covers.py 的产出档位一致

  const grid = document.getElementById("song-grid");
  const count = document.getElementById("song-count");
  const error = document.getElementById("error");
  const selectedTitle = document.getElementById("selected-title");
  const selectedArtist = document.getElementById("selected-artist");
  const momentToggle = document.getElementById("moment-toggle");
  const search = document.getElementById("music-search");
  const searchInput = document.getElementById("music-search-input");
  const searchToggle = document.getElementById("music-search-toggle");
  const searchClear = document.getElementById("music-search-clear");
  const searchResults = document.getElementById("music-search-results");
  let songs = [];
  let cards = [];
  let visibleCards = new Set();
  let searchCatalog = [];
  let selectedIndex = 0;
  let settledIndex = 0;
  let selectionOriginIndex = 0;
  let galleryPosition = 0;
  let galleryTarget = 0;
  let galleryVelocity = 0;
  let sleeveSize = 260;
  let animationFrame = 0;
  let lastFrameTime = 0;
  let resizeFrame = 0;
  let wheelSettleTimer = 0;
  let selectionIntent = false;
  let focusAfterMotion = false;
  let dragging = false;
  let dragState = null;
  let suppressClick = false;
  let searchMatches = [];
  let activeSearchIndex = -1;
  let momentsBySongId = new Map();
  let userSelectionPending = false;
  let momentRequestId = 0;
  let activeMomentSongId = "";
  let momentsLoaded = false;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const momentAudio = new Audio();
  momentAudio.preload = "auto";
  momentAudio.playsInline = true;

  function resolveMomentSource(source) {
    if (!source) return "";
    if (/^(https?:)?\/\//.test(source) || source.startsWith("/")) return source;
    return `${MUSIC_BASE}moments/${source.replace(/^\.?\//, "")}`;
  }

  function stopMoment() {
    momentRequestId++;
    momentAudio.pause();
    momentAudio.currentTime = 0;
    momentAudio.removeAttribute("src");
    momentAudio.load();
    activeMomentSongId = "";
    updateMomentToggle();
  }

  function playMomentForSong(song) {
    stopMoment();
    if (!song || !song.id) return;
    const moment = momentsBySongId.get(String(song.id));
    if (!moment || typeof moment.source !== "string" || !moment.source.trim()) return;
    const requestId = momentRequestId;
    activeMomentSongId = String(song.id);
    momentAudio.src = resolveMomentSource(moment.source.trim());
    momentAudio.load();
    updateMomentToggle();
    const playRequest = momentAudio.play();
    if (playRequest && typeof playRequest.catch === "function") {
      playRequest.catch(caught => {
        if (requestId !== momentRequestId) return;
        updateMomentToggle();
        if (caught?.name !== "NotAllowedError") {
          console.error("[music moments] 播放失败:", caught);
        }
      });
    }
  }

  momentAudio.addEventListener("ended", stopMoment);
  momentAudio.addEventListener("play", updateMomentToggle);
  momentAudio.addEventListener("pause", updateMomentToggle);

  function updateMomentToggle() {
    if (!momentToggle) return;
    const song = songs[selectedIndex];
    const moment = song && momentsBySongId.get(String(song.id));
    momentToggle.hidden = !moment;
    const isPlaying = activeMomentSongId === String(song?.id || "") && !momentAudio.paused;
    const label = isPlaying ? "暂停 Moment" : "播放 Moment";
    momentToggle.setAttribute("aria-label", label);
    momentToggle.title = label;
    momentToggle.querySelector(".moment-toggle-icon").textContent = isPlaying ? "Ⅱ" : "▶";
  }

  function toggleMomentPlayback() {
    const song = songs[selectedIndex];
    if (!song || !momentsBySongId.has(String(song.id))) return;
    if (activeMomentSongId === String(song.id) && !momentAudio.paused) {
      momentAudio.pause();
      return;
    }
    if (activeMomentSongId === String(song.id) && momentAudio.currentSrc) {
      const playRequest = momentAudio.play();
      if (playRequest && typeof playRequest.catch === "function") {
        playRequest.catch(caught => console.error("[music moments] 播放失败:", caught));
      }
      return;
    }
    playMomentForSong(song);
  }

  async function loadMoments() {
    const url = `${MUSIC_BASE}moments.json?v=${MOMENTS_VERSION}`;
    try {
      const result = await fetchCollectionJson(url);
      momentsBySongId = new Map();
      if (!result.ok) {
        showCollectionError(error, result);
        return;
      }
      if (!Array.isArray(result.data)) {
        const detail = `实际类型：${result.data === null ? "null" : typeof result.data}；moments.json 必须是 Moment 对象数组 []`;
        console.error(`[music moments] Moments 数据格式错误: ${detail}`);
        showCollectionError(error, { url, kind: "data", reason: "Moments 数据格式错误", detail });
        return;
      }

      const momentErrors = [];
      const seenSongIds = new Set();
      for (const moment of result.data) {
        const location = `moments.json 第 ${result.data.indexOf(moment) + 1} 条`;
        if (!moment || typeof moment !== "object" || Array.isArray(moment)) {
          momentErrors.push(`${location}：Moment 记录必须是对象`);
          continue;
        }
        const songId = typeof moment.songId === "string" ? moment.songId.trim() : "";
        if (!songId || !songs.some(song => String(song.id || "") === songId)) {
          momentErrors.push(`${location}：songId "${songId}" 不存在于 songs.json`);
          continue;
        }
        if (seenSongIds.has(songId)) {
          momentErrors.push(`${location}：songId "${songId}" 重复配置；一首歌曲最多一个 Moment`);
          continue;
        }
        if (typeof moment.source !== "string" || !moment.source.trim() ||
            typeof moment.title !== "string" || !moment.title.trim() ||
            typeof moment.sourceInfo !== "string" || !moment.sourceInfo.trim() ||
            typeof moment.duration !== "number" || !Number.isFinite(moment.duration) || moment.duration <= 0) {
          momentErrors.push(`${location}：Moment 字段无效`);
          continue;
        }
        seenSongIds.add(songId);
        momentsBySongId.set(songId, moment);
      }

      if (momentErrors.length) {
        const detail = momentErrors.join("；");
        console.error(`[music moments] ${detail}`);
        showCollectionError(error, { url, kind: "data", reason: "Moments 配置错误", detail });
      }
      momentsLoaded = true;
      if (userSelectionPending && songs[selectedIndex]) {
        userSelectionPending = false;
        playMomentForSong(songs[selectedIndex]);
      }
      updateMomentToggle();
    } catch (caught) {
      momentsBySongId = new Map();
      const detail = caught instanceof Error ? caught.message : String(caught);
      console.error("[music moments] 加载失败:", caught);
      showCollectionError(error, { url, kind: "unknown", reason: "Moments 加载失败", detail });
    }
  }

  function safeText(value) {
    return String(value ?? "");
  }

  function escapeHtml(value) {
    return safeText(value).replace(/[&<>"']/g, char => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;"
    }[char]));
  }

  function normalizeSearchText(value) {
    return safeText(value)
      .normalize("NFKC")
      .toLocaleLowerCase()
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .replace(/[\p{P}\p{S}\s]/gu, "");
  }

  function tokenizeSearchText(value) {
    return safeText(value)
      .normalize("NFKC")
      .toLocaleLowerCase()
      .split(/[\p{P}\p{S}\s]+/u)
      .map(normalizeSearchText)
      .filter(Boolean);
  }

  function editDistanceAtMostOne(left, right) {
    const a = Array.from(left);
    const b = Array.from(right);
    if (Math.abs(a.length - b.length) > 1) return false;

    let i = 0;
    let j = 0;
    let edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        i++;
        j++;
        continue;
      }

      if (++edits > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else if (a[i] === b[j + 1] && a[i + 1] === b[j]) {
        i += 2;
        j += 2;
      } else {
        i++;
        j++;
      }
    }

    return edits + Number(i < a.length || j < b.length) <= 1;
  }

  function getSearchScore(entry, query, terms) {
    let score = 0;
    const fields = [
      { value: entry.title, tokens: entry.titleTokens, weight: 3 },
      { value: entry.artist, tokens: entry.artistTokens, weight: 2 },
      { value: entry.album, tokens: entry.albumTokens, weight: 1 }
    ];

    for (const field of fields) {
      if (query === field.value) score = Math.max(score, 1000 * field.weight);
      else if (query.length >= 2 && field.value.startsWith(query)) {
        score = Math.max(score, 750 * field.weight);
      } else if (query.length >= 2 && field.value.includes(query)) {
        score = Math.max(score, 600 * field.weight);
      }
    }

    for (const term of terms) {
      let termScore = 0;
      for (const field of fields) {
        if (field.value === term || field.tokens.includes(term)) {
          termScore = Math.max(termScore, 120 * field.weight);
          continue;
        }

        if (field.value.startsWith(term) || field.tokens.some(token => token.startsWith(term))) {
          termScore = Math.max(termScore, 90 * field.weight);
          continue;
        }

        if (field.value.includes(term) || field.tokens.some(token => token.includes(term))) {
          termScore = Math.max(termScore, 70 * field.weight);
          continue;
        }

        if (term.length >= 4 && field.tokens.some(token =>
          Math.abs(Array.from(token).length - Array.from(term).length) <= 1
            && editDistanceAtMostOne(token, term))) {
          termScore = Math.max(termScore, 35 * field.weight);
        }
      }

      if (!termScore) return 0;
      score += termScore;
    }

    return score;
  }

  function searchSongs(query) {
    const normalizedQuery = normalizeSearchText(query);
    const terms = tokenizeSearchText(query);
    if (!normalizedQuery || !terms.length) return [];

    return searchCatalog
      .map(entry => ({ index: entry.index, score: getSearchScore(entry, normalizedQuery, terms) }))
      .filter(match => match.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index);
  }

  function renderSearchResults() {
    const query = searchInput.value.trim();
    searchClear.hidden = !query;
    searchMatches = searchSongs(query);
    activeSearchIndex = searchMatches.length ? 0 : -1;

    if (!query) {
      searchResults.replaceChildren();
      searchResults.classList.remove("is-visible");
      searchResults.setAttribute("aria-hidden", "true");
      searchInput.setAttribute("aria-expanded", "false");
      searchInput.removeAttribute("aria-activedescendant");
      return;
    }

    const countLabel = searchMatches.length > 6
      ? `<div class="music-search-count">${searchMatches.length} results</div>`
      : "";
    const rows = searchMatches.map((match, resultIndex) => {
      const song = songs[match.index];
      return `
        <button class="music-search-result${resultIndex === activeSearchIndex ? " is-active" : ""}" type="button" role="option" id="music-search-option-${match.index}" data-song-index="${match.index}" aria-selected="${resultIndex === activeSearchIndex}">
          <span class="music-search-result-title">${escapeHtml(song.title)}</span>
          <span class="music-search-result-artist">${escapeHtml(song.artist || "")}</span>
        </button>
      `;
    }).join("");

    searchResults.innerHTML = searchMatches.length
      ? `${countLabel}<div class="music-search-options">${rows}</div>`
      : '<p class="music-search-empty">No matching songs</p>';
    searchResults.classList.add("is-visible");
    searchResults.setAttribute("aria-hidden", "false");
    searchInput.setAttribute("aria-expanded", "true");
    if (activeSearchIndex >= 0) {
      searchInput.setAttribute("aria-activedescendant", `music-search-option-${searchMatches[activeSearchIndex].index}`);
    } else {
      searchInput.removeAttribute("aria-activedescendant");
    }
  }

  function setActiveSearchResult(index) {
    if (!searchMatches.length) return;
    activeSearchIndex = (index + searchMatches.length) % searchMatches.length;
    const options = searchResults.querySelectorAll(".music-search-result");
    options.forEach((option, optionIndex) => {
      const active = optionIndex === activeSearchIndex;
      option.classList.toggle("is-active", active);
      option.setAttribute("aria-selected", String(active));
    });

    const match = searchMatches[activeSearchIndex];
    searchInput.setAttribute("aria-activedescendant", `music-search-option-${match.index}`);
    searchResults.querySelector(".is-active")?.scrollIntoView({ block: "nearest" });
  }

  function closeSearch({ restoreFocus = false } = {}) {
    search.classList.remove("is-expanded");
    searchToggle.setAttribute("aria-expanded", "false");
    searchToggle.setAttribute("aria-label", "Open song search");
    searchInput.value = "";
    renderSearchResults();
    if (restoreFocus) searchToggle.focus();
  }

  function selectSearchResult(index) {
    if (!Number.isInteger(index) || index < 0 || index >= songs.length) return;
    moveToSong(index);
    closeSearch();
  }

  function bindSearch() {
    searchToggle.addEventListener("click", () => {
      if (search.classList.contains("is-expanded")) {
        if (searchInput.value.trim()) {
          searchInput.focus();
          return;
        }
        closeSearch();
        return;
      }

      search.classList.add("is-expanded");
      searchToggle.setAttribute("aria-expanded", "true");
      searchToggle.setAttribute("aria-label", "Close song search");
      searchInput.focus();
    });

    searchInput.addEventListener("input", renderSearchResults);
    searchClear.addEventListener("click", () => {
      searchInput.value = "";
      renderSearchResults();
      searchInput.focus();
    });

    searchInput.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeSearch({ restoreFocus: true });
      } else if (event.key === "ArrowDown" && searchMatches.length) {
        event.preventDefault();
        setActiveSearchResult(activeSearchIndex + 1);
      } else if (event.key === "ArrowUp" && searchMatches.length) {
        event.preventDefault();
        setActiveSearchResult(activeSearchIndex - 1);
      } else if (event.key === "Enter" && activeSearchIndex >= 0) {
        event.preventDefault();
        selectSearchResult(searchMatches[activeSearchIndex].index);
      }
    });

    searchResults.addEventListener("click", event => {
      const result = event.target.closest(".music-search-result");
      if (!result || !searchResults.contains(result)) return;
      selectSearchResult(Number(result.dataset.songIndex));
    });

    document.addEventListener("pointerdown", event => {
      if (!search.contains(event.target) && search.classList.contains("is-expanded")) closeSearch();
    });
  }

  function resolveAsset(path) {
    if (!path) return "";
    if (/^(https?:)?\/\//.test(path) || path.startsWith("/")) return path;
    return MUSIC_BASE + path.replace(/^\.?\//, "");
  }

  /* Keep srcset selection aligned with the responsive sleeve sizes in style.css. */
  const SIZES = "(max-width: 359px) 140px, (max-width: 600px) 180px, (max-width: 850px) 230px, 290px";

  /* 新版封面：多尺寸 WebP + srcset/sizes，JPG 仅作加载失败兜底。
     img 主干名来自 songs.json（由 tools/optimize_music_covers.py 生成），
     运行期只做简单拼接，不做复杂的字符串转换。 */
  function responsiveCover(song, index, title, prioritize = false) {
    const fallback = resolveAsset(song.cover);
    const base = safeText(song.img).trim();
    const eager = prioritize;

    const loading = eager
      ? 'loading="eager" fetchpriority="high"'
      : 'loading="lazy"';

    if (!base) {
      // 没有衍生图信息（例如老数据）——直接用原图，行为与旧版一致
      const source = eager ? `src="${escapeHtml(fallback)}"` : `data-src="${escapeHtml(fallback)}"`;
      return `<img class="cover" draggable="false" ${source} alt="${escapeHtml(title)}" width="480" height="480" ${loading} decoding="async">`;
    }

    const srcset = WIDTHS.map(w => `${MUSIC_BASE}assets/${base}-${w}.webp ${w}w`).join(", ");
    const sources = eager
      ? `src="${escapeHtml(`${MUSIC_BASE}assets/${base}-480.webp`)}" srcset="${escapeHtml(srcset)}" sizes="${escapeHtml(SIZES)}"`
      : `data-src="${escapeHtml(`${MUSIC_BASE}assets/${base}-480.webp`)}" data-srcset="${escapeHtml(srcset)}" data-sizes="${escapeHtml(SIZES)}"`;

    return `<img
          class="cover"
          draggable="false"
          ${sources}
          alt="${escapeHtml(title)}"
          width="480" height="480"
          data-fallback="${escapeHtml(fallback)}"
          ${loading}
          decoding="async"
        >`;
  }

  function render(songList) {
    songs = songList;
    searchCatalog = songs.map((song, index) => {
      const title = safeText(song.title);
      const artist = safeText(song.artist);
      const album = safeText(song.album);
      return {
        index,
        title: normalizeSearchText(title),
        artist: normalizeSearchText(artist),
        album: normalizeSearchText(album),
        titleTokens: tokenizeSearchText(title),
        artistTokens: tokenizeSearchText(artist),
        albumTokens: tokenizeSearchText(album)
      };
    });
    grid.innerHTML = songs.map((song, index) => {
      const title = safeText(song.title);
      const lyricist = safeText(song.lyricist);
      const composer = safeText(song.composer) || "未找到曲作者";
      const image = responsiveCover(song, index, title);

      const credits = `
        <div class="credit-overlay" aria-label="${escapeHtml(`${title} 词曲作者`)}">
          ${lyricist ? `<p><span>词</span>${escapeHtml(lyricist)}</p>` : ""}
          <p><span>曲</span>${escapeHtml(composer)}</p>
        </div>
      `;
      const externalLink = song.url
        ? `<a class="external" href="${escapeHtml(song.url)}" target="_blank" rel="noopener noreferrer" aria-label="在新窗口打开 ${escapeHtml(title)}" title="打开歌曲链接">↗</a>`
        : "";

      return `
        <article class="song-card" role="listitem">
          <div class="cover-stage">
            <div class="record-label" aria-hidden="true">
              <span class="record-label-title">${escapeHtml(title)}</span>
              <span class="record-label-artist">${escapeHtml(song.artist || "")}</span>
            </div>
            <button class="cover-select" type="button" data-index="${index}" aria-pressed="false" aria-label="选择唱片：${escapeHtml(title)}" tabindex="-1">
              <span class="sleeve-shell">
                <span class="sleeve-face sleeve-face--back" aria-hidden="true"></span>
                <span class="sleeve-face sleeve-face--left" aria-hidden="true"></span>
                <span class="sleeve-face sleeve-face--right" aria-hidden="true"></span>
                <span class="sleeve-face sleeve-face--top" aria-hidden="true"></span>
                <span class="sleeve-face sleeve-face--bottom" aria-hidden="true"></span>
                <span class="sleeve-face sleeve-face--front">
                  ${image}
                  ${credits}
                </span>
              </span>
            </button>
            ${externalLink}
          </div>
        </article>
      `;
    }).join("");

    count.textContent = `${songs.length} ${songs.length === 1 ? "song" : "songs"}`;
    bindCoverFallback();
    cards = Array.from(grid.querySelectorAll(".song-card"));
    measureGallery();
    const initialIndex = songs.length ? Math.min(getWallRadius(), songs.length - 1) : 0;
    selectedIndex = -1;
    settledIndex = initialIndex;
    selectionOriginIndex = initialIndex;
    galleryPosition = initialIndex;
    galleryTarget = initialIndex;
    if (songs.length) renderGallery();
  }

  function bindSelection() {
    const clampIndex = value => {
      if (!songs.length) return 0;
      return Math.min(Math.max(value, 0), songs.length - 1);
    };

    grid.addEventListener("click", event => {
      if (suppressClick) {
        suppressClick = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      const button = event.target.closest(".cover-select");
      if (!button || !grid.contains(button)) return;
      const index = Number(button.dataset.index);
      const wasSelected = Math.round(galleryTarget) === index;
      moveToSong(index);
      if (window.matchMedia("(hover: none)").matches && wasSelected) {
        const card = button.closest(".song-card");
        if (card) card.classList.toggle("is-credits-open");
      }
    });

    grid.addEventListener("pointerdown", event => {
      if ((event.pointerType !== "touch" && event.button !== 0) || dragState) return;
      if (event.target.closest(".external")) return;
      suppressClick = false;
      dragState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastTime: event.timeStamp,
        velocity: 0,
        axis: "",
        moved: false
      };
    });

    grid.addEventListener("pointermove", event => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      const dx = event.clientX - dragState.startX;
      const dy = event.clientY - dragState.startY;

      if (!dragState.axis && Math.max(Math.abs(dx), Math.abs(dy)) >= 7) {
        dragState.axis = Math.abs(dx) > Math.abs(dy) * 1.15 ? "x" : "y";
        dragState.moved = true;
        if (dragState.axis === "x") {
          grid.setPointerCapture(event.pointerId);
          dragging = true;
          grid.classList.add("is-dragging");
          beginUserMotion();
        }
      }

      if (dragState.axis !== "x") return;
      if (event.cancelable) event.preventDefault();

      const now = event.timeStamp;
      const elapsed = Math.max(8, now - dragState.lastTime) / 1000;
      const deltaX = event.clientX - dragState.lastX;
      const step = Math.max(96, sleeveSize * .64);
      const nextPosition = clampIndex(galleryPosition - deltaX / step);
      const instantaneousVelocity = (nextPosition - galleryPosition) / elapsed;
      dragState.velocity = dragState.velocity * .35 + instantaneousVelocity * .65;
      dragState.lastX = event.clientX;
      dragState.lastTime = now;
      galleryPosition = nextPosition;
      galleryTarget = nextPosition;
      galleryVelocity = dragState.velocity;
      renderGallery();
      if (!animationFrame) animationFrame = requestAnimationFrame(animateGallery);
    });

    window.addEventListener("pointerup", event => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      if (dragState.axis === "x") {
        suppressClick = true;
        dragging = false;
        grid.classList.remove("is-dragging");
        const projectedPosition = galleryPosition + dragState.velocity * .18;
        galleryTarget = clampIndex(Math.round(projectedPosition));
        galleryVelocity = dragState.velocity * .35;
        animateToTarget();
      } else if (dragState.moved && dragState.axis === "y") {
        suppressClick = event.pointerType !== "touch";
      }
      dragState = null;
    }, true);

    window.addEventListener("pointercancel", event => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      dragging = false;
      dragState = null;
      grid.classList.remove("is-dragging");
      galleryVelocity = 0;
      galleryTarget = clampIndex(Math.round(galleryPosition));
      animateToTarget();
    }, true);

    grid.addEventListener("wheel", event => {
      if (event.ctrlKey) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) * .5
        ? event.deltaX
        : event.deltaY;
      if (!delta) return;
      const normalizedDelta = delta * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? grid.clientWidth
          : 1);
      const nextTarget = clampIndex(galleryTarget + normalizedDelta * .0075);
      if (nextTarget === galleryTarget) return;
      event.preventDefault();
      beginUserMotion();
      galleryTarget = nextTarget;
      animateToTarget();
      clearTimeout(wheelSettleTimer);
      wheelSettleTimer = window.setTimeout(() => {
        galleryTarget = clampIndex(Math.round(galleryTarget));
        animateToTarget();
      }, 170);
    }, { passive: false });

    document.addEventListener("keydown", event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      if (event.target.closest("input, textarea, select, [contenteditable='true'], .music-search")) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      moveBy(event.key === "ArrowRight" ? 1 : -1, true);
    });

    document.getElementById("previous-record").addEventListener("click", () => moveBy(-1));
    document.getElementById("next-record").addEventListener("click", () => moveBy(1));
    momentToggle.addEventListener("click", toggleMomentPlayback);
  }

  function clampPosition(value) {
    return Math.max(0, Math.min(value, songs.length - 1));
  }

  function beginUserMotion() {
    if (!selectionIntent) selectionOriginIndex = settledIndex;
    selectionIntent = true;
  }

  function moveToSong(index, focus = false) {
    if (!Number.isInteger(index) || index < 0 || index >= songs.length) return;
    beginUserMotion();
    galleryVelocity = 0;
    galleryTarget = index;
    focusAfterMotion ||= focus;
    animateToTarget();
  }

  function moveBy(step, focus = false) {
    const destination = clampPosition(Math.round(galleryTarget) + step);
    if (destination === galleryTarget) return;
    moveToSong(destination, focus);
  }

  function animateToTarget() {
    if (reducedMotion.matches) {
      galleryPosition = galleryTarget;
      galleryVelocity = 0;
      renderGallery();
      finishMotion();
      return;
    }
    if (!animationFrame) {
      lastFrameTime = 0;
      animationFrame = requestAnimationFrame(animateGallery);
    }
  }

  function animateGallery(timestamp) {
    animationFrame = 0;
    const elapsed = lastFrameTime ? Math.min((timestamp - lastFrameTime) / 1000, .04) : 1 / 60;
    lastFrameTime = timestamp;

    if (!dragging) {
      const difference = galleryTarget - galleryPosition;
      galleryVelocity += (difference * 72 - galleryVelocity * 17) * elapsed;
      galleryPosition = clampPosition(galleryPosition + galleryVelocity * elapsed);
    }

    renderGallery();
    if (!dragging && Math.abs(galleryTarget - galleryPosition) < .001 &&
        Math.abs(galleryVelocity) < .01) {
      galleryPosition = galleryTarget;
      galleryVelocity = 0;
      renderGallery();
      lastFrameTime = 0;
      finishMotion();
      return;
    }
    animationFrame = requestAnimationFrame(animateGallery);
  }

  function finishMotion() {
    const finalIndex = Math.round(galleryPosition);
    if (finalIndex !== selectedIndex) setSelectedSong(finalIndex);
    settledIndex = selectedIndex;

    if (selectionIntent) {
      const shouldPlayMoment = selectedIndex !== selectionOriginIndex;
      selectionIntent = false;
      if (shouldPlayMoment) {
        if (!momentsLoaded) userSelectionPending = true;
        playMomentForSong(songs[selectedIndex]);
      }
    }

    if (focusAfterMotion) {
      focusAfterMotion = false;
      cards[selectedIndex]?.querySelector(".cover-select")?.focus({ preventScroll: true });
    }
  }

  function setSelectedSong(index) {
    const previousCard = cards[selectedIndex];
    if (previousCard) {
      previousCard.classList.remove("is-selected", "is-credits-open");
      const previousButton = previousCard.querySelector(".cover-select");
      previousButton.setAttribute("aria-pressed", "false");
      previousButton.tabIndex = -1;
    }

    selectedIndex = index;
    const song = songs[selectedIndex];
    const card = cards[selectedIndex];
    if (card) {
      card.classList.add("is-selected");
      const button = card.querySelector(".cover-select");
      button.setAttribute("aria-pressed", "true");
      button.tabIndex = 0;
      const cover = button.querySelector(".cover");
      if (cover) {
        cover.loading = "eager";
        cover.fetchPriority = "high";
      }
    }

    selectedTitle.textContent = song.title;
    selectedArtist.textContent = [song.artist, song.album].filter(Boolean).join(" · ");
    updateMomentToggle();
  }

  function measureGallery() {
    const firstCard = cards[0];
    const parsedSize = firstCard ? Number.parseFloat(getComputedStyle(firstCard).width) : NaN;
    if (Number.isFinite(parsedSize) && parsedSize > 0) sleeveSize = parsedSize;
  }

  function renderGallery() {
    if (!songs.length) return;
    const centerIndex = Math.round(galleryPosition);
    if (centerIndex !== selectedIndex) setSelectedSong(centerIndex);

    const radius = getWallRadius();
    const first = Math.max(0, centerIndex - radius);
    const last = Math.min(songs.length - 1, centerIndex + radius);
    const nextVisible = new Set();
    for (let index = first; index <= last; index++) nextVisible.add(index);

    for (const index of visibleCards) {
      if (nextVisible.has(index)) continue;
      const card = cards[index];
      card.classList.remove("is-wall-visible");
      card.inert = true;
      card.setAttribute("aria-hidden", "true");
    }

    for (const index of nextVisible) {
      const card = cards[index];
      const offset = index - galleryPosition;
      const distance = Math.abs(offset);
      const direction = Math.sign(offset);
      const fan = distance * .57 + distance * distance * .028;
      const x = direction * sleeveSize * fan;
      const yaw = -direction * 72 * (1 - Math.exp(-.42 * distance));
      const depth = 46 - distance * 29 - distance * distance * 3;
      const vertical = -Math.min(distance * 2, 10);
      const scale = offset === 0 ? 1.035 : 1 - Math.min(distance * .047, .22);
      const thickness = grid.clientWidth <= 600 ? 5 : 7;

      if (!visibleCards.has(index)) {
        card.classList.add("is-wall-visible");
        card.inert = false;
        card.setAttribute("aria-hidden", "false");
        loadCoverForCard(card);
      }
      card.classList.toggle("is-selected", index === selectedIndex);
      card.style.setProperty("--offset-x", `${x}px`);
      card.style.setProperty("--offset-y", `${vertical}px`);
      card.style.setProperty("--yaw", `${yaw}deg`);
      card.style.setProperty("--label-yaw", `${-yaw}deg`);
      card.style.setProperty("--depth", `${depth}px`);
      card.style.setProperty("--scale", String(scale));
      card.style.setProperty("--sleeve-thickness", `${thickness}px`);
      card.style.setProperty("--sleeve-half-thickness", `${thickness / 2}px`);
      card.style.setProperty("--cast-shadow", String(Math.max(.08, .24 - distance * .025)));
      card.style.setProperty("--face-shade", String(Math.min(distance * .024, .17)));
      card.style.setProperty("--label-opacity", String(Math.max(.2, 1 - distance * .14)));
      card.style.setProperty("--layer", String(1000 - Math.round(distance * 10) + (index === selectedIndex ? 100 : 0)));
    }

    visibleCards = nextVisible;
    grid.classList.add("wall-ready");
  }

  function getWallRadius() {
    const stageHalfWidth = grid.clientWidth / 2;
    let radius = 1;
    for (let distance = 1; distance <= 8; distance++) {
      const yaw = 72 * (1 - Math.exp(-.42 * distance)) * Math.PI / 180;
      const scale = 1 - Math.min(distance * .047, .22);
      const centerX = sleeveSize * (distance * .57 + distance * distance * .028);
      const projectedHalfWidth = sleeveSize * Math.cos(yaw) * scale / 2;
      if (centerX - projectedHalfWidth > stageHalfWidth + 8) break;
      radius = distance;
    }
    return radius;
  }

  function scheduleGalleryResize() {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      measureGallery();
      renderGallery();
    });
  }

  /* 万一某个 webp 取不到，退回该首歌的原始 JPG，避免出现破图。 */
  function bindCoverFallback() {
    grid.querySelectorAll("img.cover[data-fallback]").forEach(img => {
      img.addEventListener("error", () => {
        const fallback = img.getAttribute("data-fallback");
        if (!fallback || img.dataset.fallbackUsed) return;
        img.dataset.fallbackUsed = "1";
        img.removeAttribute("srcset");
        img.removeAttribute("sizes");
        img.src = fallback;
      });
    });
  }

  function loadCoverForCard(card) {
    const image = card.querySelector(".cover[data-src]");
    if (!image) return;
    image.dataset.coverRequested = "true";
    image.loading = card.classList.contains("is-selected") ? "eager" : "lazy";
    if (card.classList.contains("is-selected")) image.fetchPriority = "high";
    const source = image.dataset.src;
    image.removeAttribute("data-src");
    if (image.dataset.sizes) {
      image.sizes = image.dataset.sizes;
      image.removeAttribute("data-sizes");
    }
    if (image.dataset.srcset) {
      image.srcset = image.dataset.srcset;
      image.removeAttribute("data-srcset");
    }
    image.src = source;
  }

  async function loadSongs() {
    const url = `${MUSIC_BASE}songs.json?v=${DATA_VERSION}`;
    setCollectionLoading(error, "歌曲数据");
    // 固定版本号 + 默认缓存：浏览器可以正常复用 songs.json。
    // 首页的 <link rel="preload" as="fetch"> 已经在并行拉取同一 URL。
    const result = await fetchCollectionJson(url, { cache: "no-cache" });

    if (!result.ok) {
      count.textContent = "";
      grid.innerHTML = "";
      showCollectionError(error, result);
      return;
    }

    if (!Array.isArray(result.data)) {
      showCollectionError(error, {
        url,
        kind: "data",
        reason: "顶层不是 JSON 数组",
        detail: `实际类型：${result.data === null ? "null" : typeof result.data}`
      });
      return;
    }

    error.hidden = true;
    render(result.data.filter(song => song && song.title && song.cover));
    loadMoments();
  }

  window.addEventListener("storage", event => {
    if (event.key === "pref-theme" && (event.newValue === "light" || event.newValue === "dark")) {
      document.documentElement.dataset.theme = event.newValue;
    }
  });

  window.addEventListener("resize", scheduleGalleryResize);
  if ("ResizeObserver" in window) new ResizeObserver(scheduleGalleryResize).observe(grid);

  /* 页脚年份：拿不到元素就跳过。
     这里刻意保留非空判断 —— 同一个脚本里若有一句「拿到元素就直接用」
     并在 null 上抛错，会把后面那句加载调用一起带走，整页数据变空。
     那种情况真实发生过（主题切换按钮被移除时）。 */
  const yearEl = document.getElementById("year");
  if (yearEl) yearEl.textContent = new Date().getFullYear();

  bindSelection();
  bindSearch();
  loadSongs();
  window.addEventListener("pagehide", stopMoment);
  window.addEventListener("beforeunload", stopMoment);
})();
