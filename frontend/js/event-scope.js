/* =========================================================
   EVENT SCOPE — chọn nhiều sự kiện cùng lúc
   Dùng chung cho Lịch, Danh sách công việc, Thành viên.
   - Mỗi sự kiện có một màu cố định (theo thứ tự event_id).
   - Lựa chọn lưu trong localStorage nên giữ nguyên khi chuyển trang.
   - Danh sách chọn rỗng nghĩa là "Tất cả sự kiện".
   Chỉ đọc bảng events, không ghi dữ liệu.
========================================================= */
(() => {
  "use strict";

  const STORAGE_KEY = "mediatask_selected_event_ids";
  const CHANGE_EVENT = "mediatask:event-scope-change";

  const PALETTE = [
    "#e0559a", // hồng
    "#7c6cf0", // tím xanh
    "#1f9d8b", // xanh ngọc
    "#f08c3a", // cam
    "#3b82f6", // xanh dương
    "#c2410c", // gạch
    "#16a34a", // xanh lá
    "#a855f7", // tím
    "#d4a017", // vàng mù tạt
    "#0891b2"  // xanh lơ
  ];

  // Từ 7 sự kiện trở lên, thanh chọn thu gọn để không tràn nhiều hàng.
  const COMPACT_LIMIT = 6;
  // Thanh thu gọn chỉ hiện tối đa 3 sự kiện đang chọn, còn lại gom vào "+k đã chọn".
  const COMPACT_PICKED_MAX = 3;

  let events = [];
  const colorById = new Map();

  /**
   * 10 màu đầu lấy từ bảng màu đã chọn sẵn; từ sự kiện thứ 11 trở đi
   * sinh màu theo góc vàng (137.5°) để các màu kế nhau luôn cách xa nhau.
   */
  function colorForIndex(index) {
    if (index < PALETTE.length) return PALETTE[index];
    const step = index - PALETTE.length;
    const hue = Math.round((18 + step * 137.508) % 360);
    const lightness = step % 2 ? 42 : 52;
    return `hsl(${hue} 62% ${lightness}%)`;
  }
  let loadPromise = null;

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[c]);
  }

  function compareIds(a, b) {
    return String(a).localeCompare(String(b), "vi", { numeric: true });
  }

  function readSelected() {
    try {
      const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      return Array.isArray(value) ? value.map(String) : [];
    } catch (_) {
      return [];
    }
  }

  function writeSelected(ids) {
    const unique = [...new Set(ids.map(String))];
    if (unique.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(unique));
    else localStorage.removeItem(STORAGE_KEY);
  }

  function emitChange() {
    document.dispatchEvent(new CustomEvent(CHANGE_EVENT, {
      detail: { selected: getSelected(), all: isAll() }
    }));
  }

  /* -------- Danh sách sự kiện & màu -------- */

  function setEvents(list) {
    const seen = new Set();
    events = (list || [])
      .filter(item => item && item.event_id != null)
      .filter(item => {
        const id = String(item.event_id);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .sort((a, b) => compareIds(a.event_id, b.event_id));

    colorById.clear();
    events.forEach((item, index) => {
      // Giu mau su kien da luu trong DB (event-colors) neu hop le,
      // chi dung bang mau theo thu tu khi su kien chua co mau rieng.
      const stored = String(item.color || "").trim();
      colorById.set(
        String(item.event_id),
        /^#[0-9a-f]{6}$/i.test(stored) ? stored.toLowerCase() : colorForIndex(index)
      );
    });

    // Bỏ các sự kiện đã chọn nhưng không còn hoạt động.
    const known = new Set(events.map(item => String(item.event_id)));
    const selected = readSelected();
    const kept = selected.filter(id => known.has(id));
    if (events.length && kept.length !== selected.length) writeSelected(kept);

    return events;
  }

  function getEvents() {
    return events.slice();
  }

  function getEvent(eventId) {
    return events.find(item => String(item.event_id) === String(eventId)) || null;
  }

  function colorOf(eventId) {
    return colorById.get(String(eventId)) || "var(--primary)";
  }

  function labelOf(eventOrId) {
    const item = typeof eventOrId === "object" ? eventOrId : getEvent(eventOrId);
    if (!item) return eventOrId ? String(eventOrId) : "Chưa gắn sự kiện";
    return item.event_label || item.event_id;
  }

  /**
   * Tải các sự kiện chưa hoàn thành của workspace.
   * Trả về [] nếu không tải được để trang vẫn hoạt động.
   */
  function load(client, { force = false } = {}) {
    if (loadPromise && !force) return loadPromise;
    if (!client?.from) return Promise.resolve(setEvents([]));

    loadPromise = client
      .from("events")
      .select("event_id, event_label, event_category, category_note, is_completed, color, first_on_air_date, last_on_air_date, workspace_id")
      .then(({ data, error }) => {
        if (error) throw error;
        return setEvents((data || []).filter(item => item.is_completed !== true));
      })
      .catch(error => {
        console.warn("[event-scope] Không tải được danh sách sự kiện:", error);
        loadPromise = null;
        return setEvents([]);
      });

    return loadPromise;
  }

  /* -------- Lựa chọn -------- */

  function getSelected() {
    return readSelected();
  }

  function isAll() {
    const selected = readSelected();
    return !selected.length || (events.length > 0 && selected.length >= events.length);
  }

  function includes(eventId) {
    if (isAll()) return true;
    return readSelected().includes(String(eventId));
  }

  function setSelected(ids) {
    const list = [...new Set((ids || []).map(String))];
    writeSelected(events.length && list.length >= events.length ? [] : list);
    emitChange();
  }

  function toggle(eventId) {
    const id = String(eventId);
    const current = isAll() ? [] : readSelected();
    const next = current.includes(id)
      ? current.filter(item => item !== id)
      : [...current, id];
    setSelected(next);
  }

  function selectOnly(eventId) {
    setSelected([String(eventId)]);
  }

  function onChange(callback) {
    const handler = event => callback(event.detail);
    document.addEventListener(CHANGE_EVENT, handler);
    return () => document.removeEventListener(CHANGE_EVENT, handler);
  }

  // Đồng bộ khi chọn sự kiện ở tab khác.
  window.addEventListener("storage", event => {
    if (event.key === STORAGE_KEY) emitChange();
  });

  /* -------- Thanh chọn sự kiện -------- */

  /**
   * Hiển thị thanh chip chọn sự kiện trong container.
   * options.counts: Map/object event_id -> số lượng hiển thị cạnh tên.
   * options.countLabel: chữ đi kèm số lượng (vd. "việc").
   */
  function mount(container, options = {}) {
    if (!container) return { render() {} };
    let opts = { ...options };
    let expanded = false;
    // Vị trí danh sách được giữ cố định từ lúc mở đến lúc đóng,
    // để tick chọn (thêm chip, nút dịch sang phải) không làm danh sách nhảy.
    let popLeft = null;
    // "all": chọn trong tất cả sự kiện; "picked": chỉ xem các sự kiện đang chọn.
    let popMode = "all";
    let pickedSnapshot = [];
    let query = "";

    function normalize(value) {
      return String(value || "")
        .normalize("NFD").replace(/[̀-ͯ]/g, "")
        .replace(/đ/g, "d").replace(/Đ/g, "D")
        .toLowerCase();
    }

    function applySearch() {
      const needle = normalize(query.trim());
      let shown = 0;
      container.querySelectorAll("[data-scope-option]").forEach(option => {
        const match = !needle || normalize(option.dataset.search).includes(needle);
        option.hidden = !match;
        if (match) shown++;
      });
      const empty = container.querySelector(".event-scope-no-match");
      if (empty) empty.hidden = shown > 0;
    }

    function countFor(id) {
      const counts = opts.counts;
      if (!counts) return null;
      const value = counts instanceof Map ? counts.get(String(id)) : counts[String(id)];
      return Number.isFinite(value) ? value : 0;
    }

    function render(nextOptions) {
      if (nextOptions) opts = { ...opts, ...nextOptions };
      const all = isAll();
      const selected = new Set(readSelected());
      const title = opts.title || "Sự kiện";
      // Con số cạnh tên sự kiện nghĩa là gì (hiện khi rê chuột).
      const countUnit = opts.countLabel || "công việc";

      if (!events.length) {
        container.innerHTML = `
          <div class="event-scope is-empty">
            <span class="event-scope-label"><i data-lucide="layers" aria-hidden="true"></i>${esc(title)}</span>
            <span class="event-scope-hint">${esc(opts.emptyText || "Chưa có sự kiện nào đang hoạt động.")}</span>
          </div>`;
        window.lucide?.createIcons?.();
        return;
      }

      const totalCount = opts.counts
        ? events.reduce((sum, item) => sum + countFor(item.event_id), 0)
        : events.length;

      const chipHTML = (item, removable = false) => {
        const id = String(item.event_id);
        const active = !all && selected.has(id);
        const count = countFor(id);
        const dates = [item.first_on_air_date, item.last_on_air_date].filter(Boolean).join(" → ");
        const tip = [labelOf(item), item.event_category, dates].filter(Boolean).join(" · ") +
          "\nGiữ Ctrl khi bấm để chọn nhiều sự kiện";
        return `
          <button type="button" class="event-chip${active ? " is-active" : ""}"
                  data-event-scope="${esc(id)}" aria-pressed="${active}"
                  data-search="${esc([labelOf(item), item.event_category, id].filter(Boolean).join(" "))}"
                  style="--ev:${colorOf(id)}" title="${esc(tip)}">
            <span class="event-chip-dot" aria-hidden="true"></span>
            <span class="event-chip-name">${esc(labelOf(item))}</span>
            ${count != null ? `<span class="event-chip-count" title="${count} ${esc(countUnit)}">${count}</span>` : ""}
            ${removable ? `<span class="event-chip-remove" data-scope-remove="${esc(id)}" title="Bỏ chọn sự kiện này" aria-label="Bỏ chọn ${esc(labelOf(item))}">×</span>` : ""}
          </button>`;
      };

      // Nhiều sự kiện: khi thu gọn chỉ hiện các sự kiện đang chọn
      // (hoặc các sự kiện nhiều việc nhất), phần còn lại nằm sau nút "+k".
      const compact = events.length > COMPACT_LIMIT;
      let visible = events;
      let pickedCount = 0;
      if (compact) {
        const picked = all ? [] : events.filter(item => selected.has(String(item.event_id)));
        pickedCount = picked.length;
        visible = picked.slice(0, COMPACT_PICKED_MAX);
      }
      const extraPicked = pickedCount - visible.length;

      const fmtDate = value => {
        const m = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
        return m ? `${m[3]}/${m[2]}` : "";
      };
      const optionHTML = item => {
        const id = String(item.event_id);
        const checked = !all && selected.has(id);
        const count = countFor(id);
        const range = [fmtDate(item.first_on_air_date), fmtDate(item.last_on_air_date)].filter(Boolean).join(" – ");
        return `
          <button type="button" class="event-scope-option${checked ? " is-checked" : ""}" role="menuitemcheckbox"
                  aria-checked="${checked}" data-scope-option="${esc(id)}" style="--ev:${colorOf(id)}"
                  data-search="${esc([labelOf(item), item.event_category, id].filter(Boolean).join(" "))}">
            <span class="event-scope-check" aria-hidden="true"></span>
            <span class="event-chip-dot" aria-hidden="true"></span>
            <span class="event-scope-option-text">
              <span class="event-scope-option-name">${esc(labelOf(item))}</span>
              ${range ? `<small>${esc(range)}</small>` : ""}
            </span>
            ${count != null ? `<span class="event-chip-count" title="${count} ${esc(countUnit)}">${count}</span>` : ""}
          </button>`;
      };

      // Chỉ hiện dòng gợi ý khi đang lọc; "Tất cả" đã tự nói lên ý đó.
      const viewing = all ? "" : `Đang xem ${selected.size}/${events.length} sự kiện`;

      const oldList = container.querySelector(".event-scope-list");
      const listScroll = oldList ? oldList.scrollTop : 0;
      const wasOpen = Boolean(container.querySelector(".event-scope-popover"));
      container.innerHTML = `
        <div class="event-scope${compact ? " is-compact" : ""}${expanded ? " is-expanded" : ""}" role="group" aria-label="Chọn sự kiện cần xem">
          <span class="event-scope-label"><i data-lucide="layers" aria-hidden="true"></i>${esc(title)}</span>
          <div class="event-scope-chips">
            <button type="button" class="event-chip is-all${all ? " is-active" : ""}"
                    data-event-scope="__all" aria-pressed="${all}">
              ${compact && all ? `Tất cả ${events.length} sự kiện` : "Tất cả"}
              ${opts.counts ? `<span class="event-chip-count" title="${totalCount} ${esc(countUnit)}">${totalCount}</span>` : ""}
            </button>
            ${compact && visible.length ? '<span class="event-scope-sep" aria-hidden="true"></span>' : ""}
            ${visible.map(item => chipHTML(item, compact)).join("")}
            ${extraPicked > 0 ? `<button type="button" class="event-chip event-scope-extra${expanded && popMode === "picked" ? " is-open" : ""}" data-scope-picked
                    aria-expanded="${expanded && popMode === "picked"}" aria-haspopup="true"
                    title="${esc(events.filter(item => selected.has(String(item.event_id))).slice(visible.length).map(item => labelOf(item)).join("\n"))}">
                +${extraPicked} đã chọn <i data-lucide="chevron-down" aria-hidden="true"></i>
              </button>` : ""}
            ${compact ? `
              <button type="button" class="event-chip event-scope-more${expanded && popMode === "all" ? " is-open" : ""}" ${expanded && popMode === "all" ? "data-scope-collapse" : "data-scope-expand"}
                      aria-expanded="${expanded && popMode === "all"}" aria-haspopup="true">
                <i data-lucide="${all ? "list-filter" : "plus"}" aria-hidden="true"></i>
                ${all ? "Chọn sự kiện" : "Thêm / đổi"} <i data-lucide="chevron-down" aria-hidden="true"></i>
              </button>` : ""}
          </div>
          ${compact && expanded ? `
            <div class="event-scope-popover${popMode === "picked" ? " is-picked" : ""}${wasOpen ? " no-anim" : ""}" role="menu" aria-label="${popMode === "picked" ? "Sự kiện đang chọn" : "Chọn sự kiện"}">
              ${popMode === "picked" ? `
                <div class="event-scope-popover-head">
                  <strong>Đang xem ${selected.size} sự kiện</strong>
                  <span>Bỏ tick để bỏ sự kiện khỏi danh sách xem</span>
                </div>` : `
                <label class="event-scope-search">
                  <i data-lucide="search" aria-hidden="true"></i>
                  <input type="search" data-scope-search placeholder="Tìm trong ${events.length} sự kiện..." value="${esc(query)}" aria-label="Tìm sự kiện">
                </label>`}
              ${opts.counts ? `<p class="event-scope-legend">Số bên phải = số ${esc(countUnit)}</p>` : ""}
              <div class="event-scope-list">
                ${(popMode === "picked"
                  ? events.filter(item => pickedSnapshot.includes(String(item.event_id)))
                  : events).map(optionHTML).join("")}
                <p class="event-scope-no-match" hidden>Không tìm thấy sự kiện.</p>
              </div>
              <div class="event-scope-popover-foot">
                ${popMode === "picked"
                  ? '<button type="button" class="event-scope-link" data-scope-switch><i data-lucide="plus" aria-hidden="true"></i>Thêm sự kiện</button>'
                  : `<button type="button" class="event-scope-link" data-scope-all>${all ? "Đang xem tất cả" : "Xem tất cả"}</button>`}
                <span>${popMode === "picked" ? (all ? "Đang xem tất cả" : "") : (all ? "" : `Đã chọn ${selected.size}`)}</span>
                <button type="button" class="event-scope-done" data-scope-collapse>Xong</button>
              </div>
            </div>` : ""}
          <span class="event-scope-hint" aria-live="polite"${viewing ? "" : " hidden"}>${esc(viewing)}</span>
        </div>`;
      if (compact && expanded) {
        applySearch();
        const list = container.querySelector(".event-scope-list");
        if (list) list.scrollTop = listScroll;
        // Mở ngay dưới nút "Chọn sự kiện" (màn hình rộng); điện thoại dùng CSS giãn full.
        const pop = container.querySelector(".event-scope-popover");
        const btn = (popMode === "picked" && container.querySelector(".event-scope-extra")) ||
          container.querySelector(".event-scope-more");
        const bar = container.querySelector(".event-scope");
        if (pop && btn && bar && window.innerWidth > 600) {
          const barBox = bar.getBoundingClientRect();
          const btnBox = btn.getBoundingClientRect();
          if (popLeft === null) popLeft = btnBox.left - barBox.left;
          const left = Math.max(8, Math.min(popLeft, barBox.width - pop.offsetWidth - 8));
          pop.style.left = left + "px";
          pop.style.right = "auto";
        }
      }
      window.lucide?.createIcons?.();
    }

    container.addEventListener("input", event => {
      if (!event.target.matches("[data-scope-search]")) return;
      query = event.target.value;
      applySearch();
    });

    function closePopover() {
      if (!expanded) return;
      expanded = false;
      query = "";
      popLeft = null;
      popMode = "all";
      render();
    }

    // Bấm ra ngoài hoặc Esc → đóng danh sách.
    document.addEventListener("click", event => {
      // Dùng composedPath: chip vừa bấm có thể đã bị vẽ lại (rời khỏi DOM).
      if (expanded && !event.composedPath().includes(container)) closePopover();
    });
    container.addEventListener("keydown", event => {
      if (event.key === "Escape" && expanded) {
        closePopover();
        container.querySelector("[data-scope-expand]")?.focus();
      }
    });

    container.addEventListener("click", event => {
      const remove = event.target.closest("[data-scope-remove]");
      if (remove) {
        event.stopPropagation();
        toggle(remove.dataset.scopeRemove);
        return;
      }
      const option = event.target.closest("[data-scope-option]");
      if (option) {
        // Trong danh sách: mỗi dòng là một ô tick, chọn được nhiều sự kiện.
        const id = option.dataset.scopeOption;
        const checked = !option.classList.contains("is-checked");
        option.classList.toggle("is-checked", checked);
        option.setAttribute("aria-checked", String(checked));
        // Để trình duyệt vẽ dấu tick trước, rồi mới lọc lại dữ liệu cả trang.
        // (Hẹn 16ms ≈ 1 khung hình; không dùng requestAnimationFrame vì tab ẩn sẽ không chạy.)
        setTimeout(() => {
          toggle(id);
          [...container.querySelectorAll("[data-scope-option]")]
            .find(item => item.dataset.scopeOption === id)?.focus({ preventScroll: true });
        }, 16);
        return;
      }
      if (event.target.closest("[data-scope-all]")) {
        setSelected([]);
        return;
      }
      if (event.target.closest("[data-scope-picked]")) {
        if (expanded && popMode === "picked") { closePopover(); return; }
        expanded = true;
        popMode = "picked";
        pickedSnapshot = readSelected();
        popLeft = null;
        render();
        container.querySelector("[data-scope-option]")?.focus({ preventScroll: true });
        return;
      }
      if (event.target.closest("[data-scope-switch]")) {
        popMode = "all";
        render();
        container.querySelector("[data-scope-search]")?.focus();
        return;
      }
      if (event.target.closest("[data-scope-expand]")) {
        expanded = true;
        popMode = "all";
        popLeft = null;
        render();
        container.querySelector("[data-scope-search]")?.focus();
        return;
      }
      if (event.target.closest("[data-scope-collapse]")) {
        closePopover();
        return;
      }
      const button = event.target.closest("[data-event-scope]");
      if (!button || !container.contains(button)) return;
      const id = button.dataset.eventScope;
      const hadFocus = document.activeElement === button;
      // Bấm thường: chỉ xem sự kiện đó (bấm lại sự kiện đang xem → Tất cả).
      // Giữ Ctrl/⌘/Shift: thêm/bớt sự kiện để xem nhiều sự kiện cùng lúc.
      if (id === "__all") setSelected([]);
      else if (event.ctrlKey || event.metaKey || event.shiftKey) toggle(id);
      else {
        const current = isAll() ? [] : readSelected();
        if (current.length === 1 && current[0] === id) setSelected([]);
        else selectOnly(id);
      }
      // Thanh được vẽ lại: trả focus về đúng chip vừa bấm, không cuộn trang.
      if (hadFocus) {
        const again = [...container.querySelectorAll("[data-event-scope]")]
          .find(item => item.dataset.eventScope === id);
        again?.focus({ preventScroll: true });
      }
    });

    const unsubscribe = onChange(() => render());
    render();
    return { render, destroy: unsubscribe };
  }

  /** Thẻ nhỏ hiển thị tên sự kiện kèm màu. */
  function badge(eventId, label) {
    const text = label || labelOf(eventId);
    return `<span class="event-badge" style="--ev:${colorOf(eventId)}" title="${esc(text)}"><span class="event-chip-dot" aria-hidden="true"></span>${esc(text)}</span>`;
  }

  /** Danh sách huy hiệu, tối đa `max` cái, phần dư gom thành "+k". */
  function badges(eventIds, max = 2) {
    const ids = [...new Set((eventIds || []).map(String))];
    const shown = ids.slice(0, max).map(id => badge(id)).join("");
    const rest = ids.slice(max);
    const more = rest.length
      ? `<span class="event-badge event-badge-more" title="${esc(rest.map(id => labelOf(id)).join("\n"))}">+${rest.length}</span>`
      : "";
    return `<span class="event-badge-list">${shown}${more}</span>`;
  }

  window.EventScope = {
    badges,
    PALETTE,
    load,
    setEvents,
    getEvents,
    getEvent,
    colorOf,
    labelOf,
    getSelected,
    isAll,
    includes,
    setSelected,
    toggle,
    selectOnly,
    onChange,
    mount,
    badge
  };
})();
