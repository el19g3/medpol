(() => {
  const GA_MEASUREMENT_ID = "G-X97CC3J36S";
  const FLAGGED_VALUE = "__flagged__";
  const THEME_STORAGE_KEY = "medpollaplis-theme";
  const FLAGGED_STORAGE_KEY = "flaggedQuestions";
  const CONSENT_STORAGE_KEY = "cookie-consent";
  const VALID_THEMES = new Set(["default", "pastel", "dark"]);

  const FLAG_ICON_SVG = `
    <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M5.27292 3.11331C5.1983 2.96937 5.03137 2.875 4.85292 2.875H4.5C4.22386 2.875 4 3.09886 4 3.375V21L5.426 19.911C6.012 19.475 6.76 19.25 7.5 19.25C8.24 19.25 8.988 19.475 9.574 19.911L12 21.822L14.426 19.911C15.012 19.475 15.76 19.25 16.5 19.25C17.24 19.25 17.988 19.475 18.574 19.911L20 21V3.375C20 3.09886 19.7761 2.875 19.5 2.875H19.1471C18.9686 2.875 18.8017 2.96937 18.7271 3.11331L16.5 7.625L14.2729 3.11331C14.1983 2.96937 14.0314 2.875 13.8529 2.875H10.1471C9.96863 2.875 9.8017 2.96937 9.72708 3.11331L7.5 7.625L5.27292 3.11331Z"/>
    </svg>
  `;

  // --- Safe Storage Helpers ---
  function safeGetItem(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function safeSetItem(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Ignore storage quota or private browsing errors
    }
  }

  function loadFlaggedIds() {
    const raw = safeGetItem(FLAGGED_STORAGE_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return [...new Set(parsed.filter((item) => typeof item === "string" && item.length > 0))];
      }
    } catch {
      // Fall back cleanly if corrupted JSON is stored
    }
    return [];
  }

  // --- Greek Normalization (mirrors lib/normalize.js) ---
  function normalizeGreek(text) {
    if (typeof text !== "string") return "";
    return text
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/ς/g, "σ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function tokenizeQuery(normalizedQuery) {
    if (!normalizedQuery) return [];
    return normalizedQuery.split(" ").filter(Boolean);
  }

  function matchesTokens(text, tokens) {
    for (let i = 0; i < tokens.length; i++) {
      if (!text.includes(tokens[i])) return false;
    }
    return true;
  }

  function shuffleArray(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function debounce(fn, delayMs) {
    let timer = null;
    return (...args) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delayMs);
    };
  }

  // --- Strict Opt-in Google Analytics ---
  let analyticsLoaded = false;

  function loadGoogleAnalytics() {
    if (analyticsLoaded) return;
    analyticsLoaded = true;

    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() {
      window.dataLayer.push(arguments);
    };
    window.gtag("js", new Date());
    window.gtag("config", GA_MEASUREMENT_ID);

    const script = document.createElement("script");
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
    document.head.appendChild(script);
  }

  document.addEventListener("DOMContentLoaded", () => {
    // --- DOM References ---
    const quizContainer = document.getElementById("quiz-container");
    const categoryFilter = document.getElementById("category-filter");
    const paginationContainer = document.getElementById("pagination-container");
    const searchBar = document.getElementById("search-bar");
    const searchScopeBtn = document.getElementById("search-scope-btn");
    const showAllAnswersBtn = document.getElementById("show-all-answers-btn");
    const shuffleBtn = document.getElementById("shuffle-btn");
    const reshuffleBtn = document.getElementById("reshuffle-btn");
    const questionsPerPageSelect = document.getElementById("questions-per-page");
    const subfiltersContainer = document.getElementById("subfilters");
    const chapterFilter = document.getElementById("chapter-filter");
    const groupFilter = document.getElementById("group-filter");
    const resultsCountEl = document.getElementById("results-count");
    const themeSwitcher = document.querySelector(".theme-switcher");
    const cookieBanner = document.getElementById("cookie-banner");
    const cookieAcceptBtn = document.getElementById("cookie-accept-btn");
    const cookieDeclineBtn = document.getElementById("cookie-decline-btn");

    // --- Application State ---
    let manifest = null;
    const courseBySlug = new Map();
    const courseCache = new Map();
    const inFlightCourses = new Map();
    const questionById = new Map();
    let searchIndexCache = null;
    let inFlightSearchIndex = null;

    let flaggedIds = loadFlaggedIds();
    let flaggedSet = new Set(flaggedIds);

    let selectedCourseSlug = ""; // "", FLAGGED_VALUE, or course slug
    let searchAllCourses = false;
    let shuffleEnabled = false;
    let currentPage = 1;
    let questionsPerPage = Number.parseInt(questionsPerPageSelect.value, 10) || 25;

    // Active result set: either full question objects OR lazy search-index entries
    let activeMode = "welcome"; // "welcome" | "course" | "flagged" | "global-search"
    let activeBaseQuestions = [];
    let activeQuestions = [];
    let activeSearchEntries = [];
    let activeRequestId = 0;
    let lastFailedAction = null;

    function saveFlagged() {
      flaggedIds = [...flaggedSet];
      safeSetItem(FLAGGED_STORAGE_KEY, JSON.stringify(flaggedIds));
      updateFlaggedOptionLabel();
    }

    function updateFlaggedOptionLabel() {
      const flaggedOpt = categoryFilter.querySelector(`option[value="${FLAGGED_VALUE}"]`);
      if (flaggedOpt) {
        flaggedOpt.textContent = `Με σημαιάκια (${flaggedSet.size})`;
      }
    }

    // --- Cookie Consent ---
    function initCookieConsent() {
      const consent = safeGetItem(CONSENT_STORAGE_KEY);
      if (consent === "granted" || consent === "true") {
        loadGoogleAnalytics();
        return;
      }
      if (consent === "denied") {
        return;
      }
      cookieBanner.hidden = false;
      requestAnimationFrame(() => cookieBanner.classList.add("visible"));
    }

    function hideCookieBanner() {
      cookieBanner.classList.remove("visible");
      setTimeout(() => {
        cookieBanner.hidden = true;
      }, 360);
    }

    cookieAcceptBtn.addEventListener("click", () => {
      safeSetItem(CONSENT_STORAGE_KEY, "granted");
      hideCookieBanner();
      loadGoogleAnalytics();
    });

    cookieDeclineBtn.addEventListener("click", () => {
      safeSetItem(CONSENT_STORAGE_KEY, "denied");
      hideCookieBanner();
    });

    // --- Theme ---
    function applyTheme(themeName) {
      const validTheme = VALID_THEMES.has(themeName) ? themeName : "default";
      document.documentElement.dataset.theme = validTheme;
      safeSetItem(THEME_STORAGE_KEY, validTheme);
      themeSwitcher.querySelectorAll(".theme-dot").forEach((dot) => {
        const isActive = dot.dataset.theme === validTheme;
        dot.classList.toggle("active", isActive);
        dot.setAttribute("aria-pressed", String(isActive));
      });
    }

    function initTheme() {
      const saved = safeGetItem(THEME_STORAGE_KEY) || "default";
      applyTheme(saved);
    }

    themeSwitcher.addEventListener("click", (e) => {
      const dot = e.target.closest(".theme-dot");
      if (dot) {
        applyTheme(dot.dataset.theme);
      }
    });

    // --- Versioned Data Fetching ---
    async function fetchJson(url, fetchOptions = {}) {
      const response = await fetch(url, fetchOptions);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.json();
    }

    async function loadManifest() {
      const data = await fetchJson("data/manifest.json", { cache: "no-cache" });
      manifest = data;
      courseBySlug.clear();
      for (const course of manifest.courses) {
        courseBySlug.set(course.slug, course);
      }
      populateCourseDropdown();
      renderWelcome();
    }

    async function loadCourseQuestions(slug) {
      if (courseCache.has(slug)) {
        return courseCache.get(slug);
      }
      if (inFlightCourses.has(slug)) {
        return inFlightCourses.get(slug);
      }
      const versionParam = manifest?.version ? `?v=${encodeURIComponent(manifest.version)}` : "";
      const promise = fetchJson(`data/courses/${slug}.json${versionParam}`)
        .then((questions) => {
          courseCache.set(slug, questions);
          for (const q of questions) {
            questionById.set(q.id, q);
          }
          return questions;
        })
        .finally(() => {
          inFlightCourses.delete(slug);
        });
      inFlightCourses.set(slug, promise);
      return promise;
    }

    async function loadSearchIndex() {
      if (searchIndexCache) {
        return searchIndexCache;
      }
      if (inFlightSearchIndex) {
        return inFlightSearchIndex;
      }
      const versionParam = manifest?.version ? `?v=${encodeURIComponent(manifest.version)}` : "";
      inFlightSearchIndex = fetchJson(`data/search-index.json${versionParam}`)
        .then((index) => {
          // Normalize both compact tuple [id, c, t] and legacy object { id, c, t } entries
          const normalizedItems = (index.items || []).map((entry) =>
            Array.isArray(entry)
              ? { id: entry[0], c: entry[1], t: entry[2] }
              : entry
          );
          searchIndexCache = {
            version: index.version,
            courses: index.courses || [],
            items: normalizedItems,
          };
          return searchIndexCache;
        })
        .finally(() => {
          inFlightSearchIndex = null;
        });
      return inFlightSearchIndex;
    }

    // --- UI Helpers ---
    function resetShowAllButton(hasCards) {
      showAllAnswersBtn.textContent = "Δείξε όλες τις απαντήσεις";
      showAllAnswersBtn.dataset.showingAll = "false";
      showAllAnswersBtn.disabled = !hasCards;
    }

    function updateShuffleUi() {
      const canShuffle =
        (activeMode === "course" || activeMode === "flagged") && activeBaseQuestions.length > 1;
      shuffleBtn.disabled = !canShuffle;
      const isPressed = shuffleEnabled && canShuffle;
      shuffleBtn.setAttribute("aria-pressed", String(isPressed));
      reshuffleBtn.hidden = !isPressed;
    }

    function applyActiveOrder(baseList) {
      activeBaseQuestions = baseList;
      activeQuestions = shuffleEnabled && baseList.length > 1 ? shuffleArray(baseList) : baseList;
      updateShuffleUi();
    }

    function formatCount(n) {
      return Number(n || 0).toLocaleString("el-GR");
    }

    function updateSearchUi() {
      const inCourse = Boolean(selectedCourseSlug) && selectedCourseSlug !== FLAGGED_VALUE;
      if (inCourse) {
        searchScopeBtn.hidden = false;
        searchBar.classList.add("has-scope-btn");
        searchScopeBtn.setAttribute("aria-pressed", String(searchAllCourses));
        searchScopeBtn.textContent = searchAllCourses ? "Όλα" : "Μάθημα";
        searchBar.placeholder = searchAllCourses
          ? "Αναζήτηση σε όλα τα μαθήματα..."
          : "Αναζήτηση σε αυτό το μάθημα...";
      } else {
        searchScopeBtn.hidden = true;
        searchBar.classList.remove("has-scope-btn");
        searchBar.placeholder = selectedCourseSlug === FLAGGED_VALUE
          ? "Αναζήτηση στα σημαιάκια..."
          : "Αναζήτηση σε όλα τα μαθήματα...";
      }
    }

    function updateSubfilters() {
      const course = courseBySlug.get(selectedCourseSlug);
      const isGlobalActive = searchAllCourses && normalizeGreek(searchBar.value).length > 0;
      const hasChapters = Boolean(course && course.chapters && course.chapters.length > 0);
      const hasGroups = Boolean(course && course.groups && course.groups.length > 0);

      if (!course || isGlobalActive || (!hasChapters && !hasGroups)) {
        subfiltersContainer.hidden = true;
        if (!course || (!hasChapters && !hasGroups)) {
          chapterFilter.hidden = true;
          groupFilter.hidden = true;
          chapterFilter.innerHTML = "";
          groupFilter.innerHTML = "";
        }
        return;
      }

      subfiltersContainer.hidden = false;

      if (hasChapters) {
        chapterFilter.hidden = false;
        chapterFilter.innerHTML = "";
        const allOpt = document.createElement("option");
        allOpt.value = "";
        allOpt.textContent = `Όλα τα κεφάλαια (${formatCount(course.count)})`;
        chapterFilter.appendChild(allOpt);
        const chapterCounts = course.chapterCounts || {};
        for (const ch of course.chapters) {
          const opt = document.createElement("option");
          opt.value = ch;
          const cnt = chapterCounts[ch];
          opt.textContent = cnt !== undefined ? `${ch} (${formatCount(cnt)})` : ch;
          chapterFilter.appendChild(opt);
        }
      } else {
        chapterFilter.hidden = true;
        chapterFilter.innerHTML = "";
      }

      if (hasGroups) {
        groupFilter.hidden = false;
        groupFilter.innerHTML = "";
        const allOpt = document.createElement("option");
        allOpt.value = "";
        allOpt.textContent = `Όλα τα μέρη (${formatCount(course.count)})`;
        groupFilter.appendChild(allOpt);
        const groupCounts = course.groupCounts || {};
        for (const grp of course.groups) {
          const opt = document.createElement("option");
          opt.value = grp;
          const cnt = groupCounts[grp];
          opt.textContent = cnt !== undefined ? `${grp} (${formatCount(cnt)})` : grp;
          groupFilter.appendChild(opt);
        }
      } else {
        groupFilter.hidden = true;
        groupFilter.innerHTML = "";
      }
    }

    /**
     * Dynamically updates chapter and group option counts to reflect cross-filtering
     * (e.g. selecting "Set 1" updates each specialty count to show how many are in Set 1).
     */
    function updateDynamicSubfilterCounts(courseQuestions, selectedChapter, selectedGroup, tokens) {
      const searchFiltered =
        tokens.length > 0
          ? courseQuestions.filter((q) => matchesTokens(q.searchText, tokens))
          : courseQuestions;

      if (!chapterFilter.hidden) {
        const pool = selectedGroup
          ? searchFiltered.filter((q) => q.group === selectedGroup)
          : searchFiltered;
        const counts = new Map();
        for (const q of pool) {
          for (const ch of q.chapters || []) {
            counts.set(ch, (counts.get(ch) || 0) + 1);
          }
        }
        for (const opt of chapterFilter.options) {
          if (!opt.value) {
            opt.textContent = `Όλα τα κεφάλαια (${formatCount(pool.length)})`;
            opt.disabled = false;
          } else {
            const c = counts.get(opt.value) || 0;
            opt.textContent = `${opt.value} (${formatCount(c)})`;
            opt.disabled = c === 0 && opt.value !== selectedChapter;
          }
        }
      }

      if (!groupFilter.hidden) {
        const pool = selectedChapter
          ? searchFiltered.filter((q) => (q.chapters || []).includes(selectedChapter))
          : searchFiltered;
        const counts = new Map();
        for (const q of pool) {
          if (q.group) {
            counts.set(q.group, (counts.get(q.group) || 0) + 1);
          }
        }
        for (const opt of groupFilter.options) {
          if (!opt.value) {
            opt.textContent = `Όλα τα μέρη (${formatCount(pool.length)})`;
            opt.disabled = false;
          } else {
            const c = counts.get(opt.value) || 0;
            opt.textContent = `${opt.value} (${formatCount(c)})`;
            opt.disabled = c === 0 && opt.value !== selectedGroup;
          }
        }
      }
    }

    function populateCourseDropdown() {
      categoryFilter.innerHTML = "";

      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "Επίλεξε μάθημα...";
      placeholder.selected = true;
      categoryFilter.appendChild(placeholder);

      const flaggedOpt = document.createElement("option");
      flaggedOpt.value = FLAGGED_VALUE;
      flaggedOpt.textContent = `Με σημαιάκια (${flaggedSet.size})`;
      categoryFilter.appendChild(flaggedOpt);

      // Group courses by semester
      const bySemester = new Map();
      const withoutSemester = [];
      for (const course of manifest.courses) {
        if (course.semester) {
          if (!bySemester.has(course.semester)) {
            bySemester.set(course.semester, []);
          }
          bySemester.get(course.semester).push(course);
        } else {
          withoutSemester.push(course);
        }
      }

      // Place semester-less courses (e.g. Εσωτερική Παθολογία) at the top for quick access
      if (withoutSemester.length > 0) {
        const generalGroup = document.createElement("optgroup");
        generalGroup.label = "Γενικά μαθήματα";
        for (const course of withoutSemester) {
          const opt = document.createElement("option");
          opt.value = course.slug;
          opt.textContent = `${course.name} (${formatCount(course.count)})`;
          generalGroup.appendChild(opt);
        }
        categoryFilter.appendChild(generalGroup);
      }

      for (const semester of manifest.semesters) {
        const list = bySemester.get(semester);
        if (!list || list.length === 0) continue;

        const groupEl = document.createElement("optgroup");
        groupEl.label = `${semester} Εξάμηνο`;

        for (const course of list) {
          const opt = document.createElement("option");
          opt.value = course.slug;
          opt.textContent = `${course.name} (${formatCount(course.count)})`;
          groupEl.appendChild(opt);
        }
        categoryFilter.appendChild(groupEl);
      }
    }

    function renderWelcome() {
      activeMode = "welcome";
      activeBaseQuestions = [];
      activeQuestions = [];
      activeSearchEntries = [];
      resetShowAllButton(false);
      updateShuffleUi();
      resultsCountEl.textContent = "";
      paginationContainer.innerHTML = "";
      quizContainer.innerHTML = "";

      const box = document.createElement("div");
      box.className = "initial-prompt";

      const heading = document.createElement("h2");
      heading.textContent = "Καλώς ήρθες στο MedPollaplis+";

      const subtitle = document.createElement("p");
      if (manifest) {
        const total = manifest.totalQuestions.toLocaleString("el-GR");
        subtitle.textContent = `Επίλεξε μάθημα από το μενού ή πληκτρολόγησε στην αναζήτηση για να ψάξεις στις ${total} ερωτήσεις (${manifest.courses.length} μαθήματα).`;
      } else {
        subtitle.textContent = "Επίλεξε ένα μάθημα από το μενού ή πληκτρολόγησε στην αναζήτηση.";
      }

      box.append(heading, subtitle);
      quizContainer.appendChild(box);
    }

    function renderLoading(message = "Φόρτωση ερωτήσεων...") {
      resetShowAllButton(false);
      paginationContainer.innerHTML = "";
      quizContainer.innerHTML = "";

      const box = document.createElement("div");
      box.className = "status-card";
      const p = document.createElement("p");
      p.textContent = message;
      box.appendChild(p);
      quizContainer.appendChild(box);
    }

    function renderError(message, retryFn) {
      lastFailedAction = retryFn;
      resetShowAllButton(false);
      resultsCountEl.textContent = "";
      paginationContainer.innerHTML = "";
      quizContainer.innerHTML = "";

      const box = document.createElement("div");
      box.className = "status-card";

      const heading = document.createElement("h2");
      heading.textContent = "Αποτυχία φόρτωσης";

      const p = document.createElement("p");
      p.textContent = message;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "retry-btn";
      btn.textContent = "Δοκίμασε ξανά";
      btn.addEventListener("click", () => {
        if (typeof lastFailedAction === "function") {
          lastFailedAction();
        }
      });

      box.append(heading, p, btn);
      quizContainer.appendChild(box);
    }

    function renderEmpty(title, subtitle) {
      resetShowAllButton(false);
      resultsCountEl.textContent = "0 ερωτήσεις";
      paginationContainer.innerHTML = "";
      quizContainer.innerHTML = "";

      const box = document.createElement("div");
      box.className = "initial-prompt";

      const h2 = document.createElement("h2");
      h2.textContent = title;

      const p = document.createElement("p");
      p.textContent = subtitle;

      box.append(h2, p);
      quizContainer.appendChild(box);
    }

    // --- Card Creation & Interactive Grading ---
    function buildAnswerText(q) {
      if (q.correctKeys.length > 0) {
        // Show the resolved option keys (and raw True/False label if relevant)
        const hasTrueFalseLabel = q.correctAnswers.some((a) => a === "Σωστό" || a === "Λάθος");
        if (hasTrueFalseLabel && q.correctKeys.length === 1 && q.correctAnswers.length === 1) {
          return `Σωστή απάντηση: ${q.correctKeys[0]} (${q.correctAnswers[0]})`;
        }
        return `Σωστή απάντηση: ${q.correctKeys.join(", ")}`;
      }
      if (q.correctAnswers.length > 0) {
        return `Καταχωρημένη ετικέτα απάντησης: ${q.correctAnswers.join(", ")}`;
      }
      return "Δεν έχει καταχωρηθεί σωστή απάντηση.";
    }

    function createQuestionCard(q, showCourseBadge) {
      const card = document.createElement("article");
      card.className = "question-card";
      card.dataset.questionId = q.id;
      card.dataset.graded = "false";

      const isGradable = q.correctKeys.length > 0;
      const isMulti = q.correctKeys.length > 1;
      const flagged = flaggedSet.has(q.id);

      // Flag button
      const flagBtn = document.createElement("button");
      flagBtn.type = "button";
      flagBtn.className = `flag-btn${flagged ? " flagged" : ""}`;
      flagBtn.title = flagged ? "Αφαίρεση από τα σημαιάκια" : "Σημείωση για επανάληψη";
      flagBtn.setAttribute("aria-label", flagBtn.title);
      flagBtn.setAttribute("aria-pressed", String(flagged));
      flagBtn.innerHTML = FLAG_ICON_SVG;
      card.appendChild(flagBtn);

      // Metadata badges row
      const metaRow = document.createElement("div");
      metaRow.className = "card-meta";

      if (q.uid !== null && q.uid !== undefined) {
        const uidBadge = document.createElement("span");
        uidBadge.className = "meta-badge";
        uidBadge.textContent = `#${q.uid}`;
        metaRow.appendChild(uidBadge);
      }

      if (showCourseBadge && q.category) {
        const courseBadge = document.createElement("span");
        courseBadge.className = "meta-badge meta-badge-course";
        courseBadge.textContent = q.semester ? `${q.category} · ${q.semester}` : q.category;
        metaRow.appendChild(courseBadge);
      }

      if (q.group) {
        const grpBadge = document.createElement("span");
        grpBadge.className = "meta-badge";
        grpBadge.textContent = q.group;
        metaRow.appendChild(grpBadge);
      }

      for (const ch of q.chapters || []) {
        const chBadge = document.createElement("span");
        chBadge.className = "meta-badge";
        chBadge.textContent = ch;
        metaRow.appendChild(chBadge);
      }

      if (isMulti) {
        const multiBadge = document.createElement("span");
        multiBadge.className = "meta-badge meta-badge-multi";
        multiBadge.textContent = `Πολλαπλές απαντήσεις (${q.correctKeys.length})`;
        metaRow.appendChild(multiBadge);
      } else if (!isGradable) {
        const unansBadge = document.createElement("span");
        unansBadge.className = "meta-badge meta-badge-unanswered";
        unansBadge.textContent = "Χωρίς καταχωρημένη απάντηση";
        metaRow.appendChild(unansBadge);
      }

      if (metaRow.childNodes.length > 0) {
        card.appendChild(metaRow);
      }

      // Question stem (pre-escaped safe HTML from build time)
      const qText = document.createElement("p");
      qText.className = "question-text";
      qText.innerHTML = q.questionHtml;
      card.appendChild(qText);

      // Options list
      const optionsList = document.createElement("ul");
      optionsList.className = "options-list";

      for (const opt of q.options) {
        const li = document.createElement("li");
        if (isGradable) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "option-btn";
          btn.dataset.optionKey = opt.key;
          if (isMulti) {
            btn.setAttribute("aria-pressed", "false");
          }

          const contentSpan = document.createElement("span");
          contentSpan.className = "option-content";
          contentSpan.innerHTML = opt.html;

          const indicatorSpan = document.createElement("span");
          indicatorSpan.className = "option-indicator";
          indicatorSpan.setAttribute("aria-hidden", "true");

          btn.append(contentSpan, indicatorSpan);
          li.appendChild(btn);
        } else {
          li.className = "option-static";
          li.innerHTML = opt.html;
        }
        optionsList.appendChild(li);
      }
      card.appendChild(optionsList);

      // Images (supports multiple attachments, lazy loaded)
      if (Array.isArray(q.images) && q.images.length > 0) {
        const imgWrap = document.createElement("div");
        imgWrap.className = "question-images";
        for (const src of q.images) {
          const img = document.createElement("img");
          img.src = src;
          img.alt = "Εικόνα ερώτησης";
          img.className = "question-image";
          img.loading = "lazy";
          img.decoding = "async";
          imgWrap.appendChild(img);
        }
        card.appendChild(imgWrap);
      }

      // Actions row
      const actions = document.createElement("div");
      actions.className = "card-actions";

      if (isMulti) {
        const checkBtn = document.createElement("button");
        checkBtn.type = "button";
        checkBtn.className = "check-answer-btn";
        checkBtn.textContent = "Έλεγχος";
        checkBtn.disabled = true;
        actions.appendChild(checkBtn);
      }

      const showBtn = document.createElement("button");
      showBtn.type = "button";
      showBtn.className = "show-answer-btn";
      showBtn.textContent = "Δείξε απάντηση";
      actions.appendChild(showBtn);

      if (isGradable) {
        const resetBtn = document.createElement("button");
        resetBtn.type = "button";
        resetBtn.className = "reset-answer-btn";
        resetBtn.textContent = "Επανάληψη";
        resetBtn.hidden = true;
        actions.appendChild(resetBtn);
      }

      card.appendChild(actions);

      // Answer reveal box
      const answerReveal = document.createElement("div");
      answerReveal.className = "answer-reveal";
      answerReveal.hidden = true;

      const feedbackEl = document.createElement("div");
      feedbackEl.className = "answer-feedback";
      feedbackEl.hidden = true;
      answerReveal.appendChild(feedbackEl);

      const answerHeading = document.createElement("p");
      answerHeading.className = "answer-heading";
      answerHeading.textContent = buildAnswerText(q);
      answerReveal.appendChild(answerHeading);

      if (q.justificationHtml) {
        const justP = document.createElement("p");
        justP.className = "answer-justification";
        justP.innerHTML = q.justificationHtml;
        answerReveal.appendChild(justP);
      }

      card.appendChild(answerReveal);
      return card;
    }

    function setCardAnswerVisible(card, q, visible) {
      const answerDiv = card.querySelector(".answer-reveal");
      const showBtn = card.querySelector(".show-answer-btn");
      answerDiv.hidden = !visible;
      showBtn.textContent = visible ? "Κρύψε απάντηση" : "Δείξε απάντηση";

      // If card has not been interactively graded, highlight correct options on reveal
      if (card.dataset.graded !== "true" && q && q.correctKeys.length > 0) {
        const correctSet = new Set(q.correctKeys);
        card.querySelectorAll(".option-btn").forEach((btn) => {
          const isCorrect = correctSet.has(btn.dataset.optionKey);
          const indicator = btn.querySelector(".option-indicator");
          if (visible && isCorrect) {
            btn.classList.add("option-correct");
            if (indicator) indicator.textContent = "✓";
          } else {
            btn.classList.remove("option-correct");
            if (indicator) indicator.textContent = "";
          }
        });
      }
    }

    function gradeCard(card, q, selectedKeys) {
      const correctSet = new Set(q.correctKeys);
      const selectedSet = new Set(selectedKeys);

      let correctChosen = 0;
      let wrongChosen = 0;

      card.querySelectorAll(".option-btn").forEach((btn) => {
        const key = btn.dataset.optionKey;
        const isCorrect = correctSet.has(key);
        const isSelected = selectedSet.has(key);
        const indicator = btn.querySelector(".option-indicator");

        btn.classList.remove("option-selected", "option-correct", "option-wrong", "option-missed");
        btn.disabled = true;

        if (isSelected && isCorrect) {
          correctChosen++;
          btn.classList.add("option-correct");
          if (indicator) indicator.textContent = "✓";
        } else if (isSelected && !isCorrect) {
          wrongChosen++;
          btn.classList.add("option-wrong");
          if (indicator) indicator.textContent = "✕";
        } else if (!isSelected && isCorrect) {
          btn.classList.add(q.correctKeys.length > 1 ? "option-missed" : "option-correct");
          if (indicator) indicator.textContent = "✓";
        } else if (indicator) {
          indicator.textContent = "";
        }
      });

      const feedbackEl = card.querySelector(".answer-feedback");
      feedbackEl.hidden = false;
      feedbackEl.className = "answer-feedback";

      if (correctChosen === correctSet.size && wrongChosen === 0) {
        feedbackEl.classList.add("feedback-correct");
        feedbackEl.textContent = "Σωστά!";
      } else if (q.correctKeys.length > 1 && correctChosen > 0) {
        feedbackEl.classList.add("feedback-partial");
        feedbackEl.textContent = `Μερικώς σωστά (${correctChosen}/${correctSet.size})`;
      } else {
        feedbackEl.classList.add("feedback-wrong");
        feedbackEl.textContent = "Λάθος απάντηση";
      }

      card.dataset.graded = "true";

      const checkBtn = card.querySelector(".check-answer-btn");
      if (checkBtn) checkBtn.hidden = true;

      const resetBtn = card.querySelector(".reset-answer-btn");
      if (resetBtn) resetBtn.hidden = false;

      setCardAnswerVisible(card, q, true);
    }

    function resetCard(card, q) {
      card.dataset.graded = "false";
      card.querySelectorAll(".option-btn").forEach((btn) => {
        btn.disabled = false;
        btn.classList.remove("option-selected", "option-correct", "option-wrong", "option-missed");
        if (q.correctKeys.length > 1) {
          btn.setAttribute("aria-pressed", "false");
        }
        const indicator = btn.querySelector(".option-indicator");
        if (indicator) indicator.textContent = "";
      });

      const feedbackEl = card.querySelector(".answer-feedback");
      if (feedbackEl) {
        feedbackEl.hidden = true;
        feedbackEl.textContent = "";
      }

      const checkBtn = card.querySelector(".check-answer-btn");
      if (checkBtn) {
        checkBtn.hidden = false;
        checkBtn.disabled = true;
      }

      const resetBtn = card.querySelector(".reset-answer-btn");
      if (resetBtn) resetBtn.hidden = true;

      setCardAnswerVisible(card, q, false);
    }

    // --- Pagination & Rendering ---
    function buildPageRange(current, total) {
      if (total <= 7) {
        return Array.from({ length: total }, (_, idx) => idx + 1);
      }
      const pages = new Set([1, total, current - 1, current, current + 1]);
      if (current <= 3) {
        pages.add(2);
        pages.add(3);
        pages.add(4);
      } else if (current >= total - 2) {
        pages.add(total - 3);
        pages.add(total - 2);
        pages.add(total - 1);
      }
      const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
      const output = [];
      for (let i = 0; i < sorted.length; i++) {
        if (i > 0 && sorted[i] - sorted[i - 1] > 1) {
          output.push("ellipsis");
        }
        output.push(sorted[i]);
      }
      return output;
    }

    function renderPagination(totalItems) {
      paginationContainer.innerHTML = "";
      const pageCount = Math.ceil(totalItems / questionsPerPage);
      if (pageCount <= 1) return;

      const controls = document.createElement("div");
      controls.className = "pagination-controls";

      const prevBtn = document.createElement("button");
      prevBtn.type = "button";
      prevBtn.id = "prev-btn";
      prevBtn.textContent = "Προηγούμενη";
      prevBtn.disabled = currentPage <= 1;
      controls.appendChild(prevBtn);

      for (const item of buildPageRange(currentPage, pageCount)) {
        if (item === "ellipsis") {
          const dots = document.createElement("span");
          dots.className = "page-ellipsis";
          dots.setAttribute("aria-hidden", "true");
          dots.textContent = "…";
          controls.appendChild(dots);
        } else {
          const pageBtn = document.createElement("button");
          pageBtn.type = "button";
          pageBtn.className = `page-btn${item === currentPage ? " active" : ""}`;
          pageBtn.dataset.page = String(item);
          pageBtn.textContent = String(item);
          if (item === currentPage) {
            pageBtn.setAttribute("aria-current", "page");
          }
          controls.appendChild(pageBtn);
        }
      }

      const nextBtn = document.createElement("button");
      nextBtn.type = "button";
      nextBtn.id = "next-btn";
      nextBtn.textContent = "Επόμενη";
      nextBtn.disabled = currentPage >= pageCount;
      controls.appendChild(nextBtn);

      if (pageCount > 5) {
        const jumpForm = document.createElement("form");
        jumpForm.className = "page-jump-form";
        jumpForm.dataset.pageCount = String(pageCount);

        const jumpLabel = document.createElement("label");
        jumpLabel.htmlFor = "page-jump-input";
        jumpLabel.textContent = "Σελίδα:";

        const jumpInput = document.createElement("input");
        jumpInput.type = "number";
        jumpInput.id = "page-jump-input";
        jumpInput.className = "page-jump-input";
        jumpInput.min = "1";
        jumpInput.max = String(pageCount);
        jumpInput.value = String(currentPage);
        jumpInput.setAttribute("aria-label", `Μετάβαση σε σελίδα (1 έως ${pageCount})`);

        const totalSpan = document.createElement("span");
        totalSpan.className = "page-jump-total";
        totalSpan.textContent = `/ ${pageCount}`;

        const jumpBtn = document.createElement("button");
        jumpBtn.type = "submit";
        jumpBtn.className = "page-jump-btn";
        jumpBtn.textContent = "Πήγαινε";

        jumpForm.append(jumpLabel, jumpInput, totalSpan, jumpBtn);
        controls.appendChild(jumpForm);
      }

      paginationContainer.appendChild(controls);
    }

    function renderQuestionPage(pageQuestions, totalItems, showCourseBadge) {
      quizContainer.innerHTML = "";

      if (totalItems === 0 || pageQuestions.length === 0) {
        if (activeMode === "flagged") {
          renderEmpty(
            "Δεν υπάρχουν ερωτήσεις με σημαιάκι.",
            "Πάτησε το εικονίδιο της σημαίας σε οποιαδήποτε ερώτηση για να την αποθηκεύσεις εδώ."
          );
        } else {
          renderEmpty(
            "Δεν βρέθηκαν ερωτήσεις.",
            "Δοκίμασε διαφορετικά φίλτρα ή καθάρισε την αναζήτηση."
          );
        }
        return;
      }

      const startNumber = (currentPage - 1) * questionsPerPage + 1;
      const endNumber = startNumber + pageQuestions.length - 1;
      resultsCountEl.textContent = `Εμφάνιση ${startNumber}–${endNumber} από ${totalItems.toLocaleString("el-GR")}`;

      const fragment = document.createDocumentFragment();
      for (const q of pageQuestions) {
        fragment.appendChild(createQuestionCard(q, showCourseBadge));
      }
      quizContainer.appendChild(fragment);

      resetShowAllButton(true);
      renderPagination(totalItems);
    }

    async function renderCurrentPage() {
      const requestId = ++activeRequestId;

      if (activeMode === "welcome") {
        renderWelcome();
        return;
      }

      if (activeMode === "global-search") {
        const total = activeSearchEntries.length;
        const pageCount = Math.max(1, Math.ceil(total / questionsPerPage));
        if (currentPage > pageCount) currentPage = pageCount;

        if (total === 0) {
          renderQuestionPage([], 0, true);
          return;
        }

        const start = (currentPage - 1) * questionsPerPage;
        const pageEntries = activeSearchEntries.slice(start, start + questionsPerPage);

        const neededSlugs = [
          ...new Set(pageEntries.map((entry) => searchIndexCache.courses[entry.c]).filter(Boolean)),
        ];
        const uncached = neededSlugs.filter((slug) => !courseCache.has(slug));

        if (uncached.length > 0) {
          renderLoading("Φόρτωση αποτελεσμάτων αναζήτησης...");
        }

        try {
          await Promise.all(uncached.map((slug) => loadCourseQuestions(slug)));
          if (requestId !== activeRequestId) return;

          const pageQuestions = pageEntries
            .map((entry) => questionById.get(entry.id))
            .filter(Boolean);
          renderQuestionPage(pageQuestions, total, true);
        } catch {
          if (requestId !== activeRequestId) return;
          renderError(
            "Δεν ήταν δυνατή η φόρτωση των αποτελεσμάτων. Έλεγξε τη σύνδεσή σου στο διαδίκτυο.",
            () => renderCurrentPage()
          );
        }
        return;
      }

      // "course" or "flagged" mode (already loaded into activeQuestions)
      const total = activeQuestions.length;
      const pageCount = Math.max(1, Math.ceil(total / questionsPerPage));
      if (currentPage > pageCount) currentPage = pageCount;

      const start = (currentPage - 1) * questionsPerPage;
      const pageQuestions = activeQuestions.slice(start, start + questionsPerPage);
      renderQuestionPage(pageQuestions, total, activeMode === "flagged");
    }

    // --- Filtering & Mode Orchestration ---
    async function refreshView({ resetPage = true } = {}) {
      if (!manifest) return;
      if (resetPage) currentPage = 1;

      const requestId = ++activeRequestId;
      const normalizedQuery = normalizeGreek(searchBar.value);
      const searchTokens = tokenizeQuery(normalizedQuery);

      // 1. Global Search Mode: either no course selected + query, OR scope toggle is "Όλα" + query
      const shouldGlobalSearch =
        searchTokens.length > 0 &&
        ((!selectedCourseSlug) ||
          (selectedCourseSlug !== FLAGGED_VALUE && searchAllCourses));

      if (shouldGlobalSearch) {
        activeMode = "global-search";
        activeBaseQuestions = [];
        updateShuffleUi();
        subfiltersContainer.hidden = true;
        if (!searchIndexCache) {
          renderLoading("Φόρτωση ευρετηρίου αναζήτησης...");
        }
        try {
          const index = await loadSearchIndex();
          if (requestId !== activeRequestId) return;

          activeSearchEntries = index.items.filter((item) =>
            matchesTokens(item.t, searchTokens)
          );
          await renderCurrentPage();
        } catch {
          if (requestId !== activeRequestId) return;
          renderError(
            "Δεν ήταν δυνατή η φόρτωση της αναζήτησης. Έλεγξε τη σύνδεσή σου στο διαδίκτυο.",
            () => refreshView({ resetPage })
          );
        }
        return;
      }

      // 2. Welcome Mode (no course selected and empty search)
      if (!selectedCourseSlug) {
        renderWelcome();
        return;
      }

      // 3. Flagged Mode
      if (selectedCourseSlug === FLAGGED_VALUE) {
        activeMode = "flagged";
        subfiltersContainer.hidden = true;
        if (flaggedSet.size === 0) {
          applyActiveOrder([]);
          await renderCurrentPage();
          return;
        }

        if (!searchIndexCache) {
          renderLoading("Φόρτωση ερωτήσεων με σημαιάκι...");
        }

        try {
          const index = await loadSearchIndex();
          if (requestId !== activeRequestId) return;

          const neededSlugs = new Set();
          const orderedIds = [];
          for (const item of index.items) {
            if (flaggedSet.has(item.id)) {
              orderedIds.push(item.id);
              const slug = index.courses[item.c];
              if (slug && !courseCache.has(slug)) {
                neededSlugs.add(slug);
              }
            }
          }

          if (neededSlugs.size > 0) {
            renderLoading("Φόρτωση ερωτήσεων με σημαιάκι...");
            await Promise.all([...neededSlugs].map((slug) => loadCourseQuestions(slug)));
            if (requestId !== activeRequestId) return;
          }

          let list = orderedIds.map((id) => questionById.get(id)).filter(Boolean);
          if (searchTokens.length > 0) {
            list = list.filter((q) => matchesTokens(q.searchText, searchTokens));
          }
          applyActiveOrder(list);
          await renderCurrentPage();
        } catch {
          if (requestId !== activeRequestId) return;
          renderError(
            "Δεν ήταν δυνατή η φόρτωση των αποθηκευμένων ερωτήσεων. Έλεγξε τη σύνδεσή σου.",
            () => refreshView({ resetPage })
          );
        }
        return;
      }

      // 4. Single Course Mode
      activeMode = "course";
      subfiltersContainer.hidden = chapterFilter.hidden && groupFilter.hidden;
      if (!courseCache.has(selectedCourseSlug)) {
        renderLoading("Φόρτωση ερωτήσεων μαθήματος...");
      }

      try {
        const courseQuestions = await loadCourseQuestions(selectedCourseSlug);
        if (requestId !== activeRequestId) return;

        const selectedChapter = chapterFilter.hidden ? "" : chapterFilter.value;
        const selectedGroup = groupFilter.hidden ? "" : groupFilter.value;

        updateDynamicSubfilterCounts(courseQuestions, selectedChapter, selectedGroup, searchTokens);

        let filtered = courseQuestions;
        if (selectedChapter) {
          filtered = filtered.filter((q) => (q.chapters || []).includes(selectedChapter));
        }
        if (selectedGroup) {
          filtered = filtered.filter((q) => q.group === selectedGroup);
        }
        if (searchTokens.length > 0) {
          filtered = filtered.filter((q) => matchesTokens(q.searchText, searchTokens));
        }

        applyActiveOrder(filtered);
        await renderCurrentPage();
      } catch {
        if (requestId !== activeRequestId) return;
        renderError(
          "Δεν ήταν δυνατή η φόρτωση του μαθήματος. Έλεγξε τη σύνδεσή σου στο διαδίκτυο.",
          () => refreshView({ resetPage })
        );
      }
    }

    // --- Event Listeners ---
    categoryFilter.addEventListener("change", () => {
      selectedCourseSlug = categoryFilter.value;
      searchAllCourses = false;
      updateSearchUi();
      updateSubfilters();
      refreshView({ resetPage: true });
    });

    searchScopeBtn.addEventListener("click", () => {
      searchAllCourses = !searchAllCourses;
      updateSearchUi();
      if (normalizeGreek(searchBar.value).length > 0) {
        refreshView({ resetPage: true });
      }
    });

    const debouncedSearch = debounce(() => {
      refreshView({ resetPage: true });
    }, 150);

    searchBar.addEventListener("input", debouncedSearch);

    chapterFilter.addEventListener("change", () => refreshView({ resetPage: true }));
    groupFilter.addEventListener("change", () => refreshView({ resetPage: true }));

    questionsPerPageSelect.addEventListener("change", (e) => {
      questionsPerPage = Number.parseInt(e.target.value, 10) || 25;
      currentPage = 1;
      renderCurrentPage();
    });

    shuffleBtn.addEventListener("click", () => {
      if (shuffleBtn.disabled) return;
      shuffleEnabled = !shuffleEnabled;
      currentPage = 1;
      applyActiveOrder(activeBaseQuestions);
      renderCurrentPage();
    });

    reshuffleBtn.addEventListener("click", () => {
      if (!shuffleEnabled || activeBaseQuestions.length <= 1) return;
      currentPage = 1;
      applyActiveOrder(activeBaseQuestions);
      renderCurrentPage();
    });

    showAllAnswersBtn.addEventListener("click", () => {
      const cards = quizContainer.querySelectorAll(".question-card");
      if (cards.length === 0) return;

      const isCurrentlyShowingAll = showAllAnswersBtn.dataset.showingAll === "true";
      const nextShow = !isCurrentlyShowingAll;

      cards.forEach((card) => {
        const q = questionById.get(card.dataset.questionId);
        setCardAnswerVisible(card, q, nextShow);
      });

      showAllAnswersBtn.dataset.showingAll = String(nextShow);
      showAllAnswersBtn.textContent = nextShow
        ? "Κρύψε όλες τις απαντήσεις"
        : "Δείξε όλες τις απαντήσεις";
    });

    paginationContainer.addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn || btn.disabled || btn.type === "submit") return;

      if (btn.id === "next-btn") {
        currentPage++;
      } else if (btn.id === "prev-btn") {
        currentPage--;
      } else if (btn.dataset.page) {
        const target = Number.parseInt(btn.dataset.page, 10);
        if (!Number.isFinite(target) || target === currentPage) return;
        currentPage = target;
      } else {
        return;
      }

      renderCurrentPage();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    paginationContainer.addEventListener("submit", (e) => {
      const form = e.target.closest(".page-jump-form");
      if (!form) return;
      e.preventDefault();

      const input = form.querySelector(".page-jump-input");
      const maxPages = Number.parseInt(form.dataset.pageCount, 10) || 1;
      const requested = Number.parseInt(input?.value, 10);
      if (!Number.isFinite(requested)) return;

      const clamped = Math.min(Math.max(1, requested), maxPages);
      currentPage = clamped;
      renderCurrentPage();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    quizContainer.addEventListener("click", (e) => {
      const card = e.target.closest(".question-card");
      if (!card) return;
      const q = questionById.get(card.dataset.questionId);
      if (!q) return;

      // 1. Flag button
      const flagBtn = e.target.closest(".flag-btn");
      if (flagBtn) {
        if (flaggedSet.has(q.id)) {
          flaggedSet.delete(q.id);
          flagBtn.classList.remove("flagged");
          flagBtn.setAttribute("aria-pressed", "false");
          flagBtn.title = "Σημείωση για επανάληψη";
          flagBtn.setAttribute("aria-label", flagBtn.title);
          saveFlagged();

          if (activeMode === "flagged") {
            activeBaseQuestions = activeBaseQuestions.filter((item) => item.id !== q.id);
            activeQuestions = activeQuestions.filter((item) => item.id !== q.id);
            updateShuffleUi();
            renderCurrentPage();
          }
        } else {
          flaggedSet.add(q.id);
          flagBtn.classList.add("flagged");
          flagBtn.setAttribute("aria-pressed", "true");
          flagBtn.title = "Αφαίρεση από τα σημαιάκια";
          flagBtn.setAttribute("aria-label", flagBtn.title);
          saveFlagged();
        }
        return;
      }

      // 2. Interactive option click
      const optionBtn = e.target.closest(".option-btn");
      if (optionBtn && !optionBtn.disabled && card.dataset.graded !== "true") {
        const key = optionBtn.dataset.optionKey;
        if (q.correctKeys.length === 1) {
          // Single-answer: grade immediately
          gradeCard(card, q, [key]);
        } else if (q.correctKeys.length > 1) {
          // Multi-answer: toggle selection
          const nowSelected = !optionBtn.classList.contains("option-selected");
          optionBtn.classList.toggle("option-selected", nowSelected);
          optionBtn.setAttribute("aria-pressed", String(nowSelected));

          const selectedCount = card.querySelectorAll(".option-btn.option-selected").length;
          const checkBtn = card.querySelector(".check-answer-btn");
          if (checkBtn) checkBtn.disabled = selectedCount === 0;
        }
        return;
      }

      // 3. Multi-answer Check button
      const checkBtn = e.target.closest(".check-answer-btn");
      if (checkBtn && !checkBtn.disabled) {
        const selectedKeys = [...card.querySelectorAll(".option-btn.option-selected")].map(
          (btn) => btn.dataset.optionKey
        );
        if (selectedKeys.length > 0) {
          gradeCard(card, q, selectedKeys);
        }
        return;
      }

      // 4. Reset attempt button
      const resetBtn = e.target.closest(".reset-answer-btn");
      if (resetBtn) {
        resetCard(card, q);
        return;
      }

      // 5. Show / Hide answer button
      const showBtn = e.target.closest(".show-answer-btn");
      if (showBtn) {
        const answerDiv = card.querySelector(".answer-reveal");
        setCardAnswerVisible(card, q, answerDiv.hidden);
      }
    });

    // --- Initial Boot ---
    initTheme();
    initCookieConsent();
    updateSearchUi();

    async function boot() {
      renderLoading("Φόρτωση μαθημάτων...");
      try {
        await loadManifest();
      } catch {
        renderError(
          "Δεν ήταν δυνατή η φόρτωση των δεδομένων. Έλεγξε τη σύνδεσή σου στο διαδίκτυο.",
          () => boot()
        );
      }
    }

    boot();
  });
})();
