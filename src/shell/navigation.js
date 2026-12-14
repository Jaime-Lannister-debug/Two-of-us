// 页面导航、搜索、分类切换与详情地址。
import { $ } from "../core/dom.js";
import { cats } from "../collections/model.js";
export function createShellNavigation(app) {
  const store = app.state;
  function go(p, s = "") {
    history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search,
    );
    app.timers.clearTimeout(store.searchDebounce);
    store.query = $("#search").value = "";
    store.diaryOpen=false;
    store.order="";
    store.page = p;
    store.filter = "全部";
    store.genreFilter = "";
    store.stateFilter = s;
    store.selectedDate = "";
    app.actions.render();
  }
  function detailId() {
    return new URLSearchParams(window.location.hash.slice(1)).get("item");
  }
  function openDetails(id) {
    store.returnY=window.scrollY;
    void app.actions.markItemRead(id);
    window.location.hash = "item=" + encodeURIComponent(id);
  }
  function leaveDetails() {
    history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search,
    );
    app.actions.render();
    if(store.returnY) window.scrollTo(0,store.returnY);
  }
  function initNavigation() {
    app.events.listen(document,"visibilitychange",()=>{
      if(document.hidden&&store.diaryOpen){
        store.diaryOpen=false;
        if($("#photoLightbox")?.open)$("#photoLightbox").close();
        app.actions.render();
      }
    });
    const sheet=$("#mobileSheet");
    $("#dock").onclick=e=>{
      const {target,panel}=e.target.dataset;
      if(target==="home")return go("home");
      if(target){ e.stopPropagation();document.getElementById(target)?.click();return; }
      if(!panel)return;
      const host=sheet.querySelector(".social-actions");
      host.replaceChildren();
      const ids=panel==="collections"?["film","music","game","wish","doing","done"]:["travel","intimacy","milestonesNav","moodBottles","journalNav"];
      for(const id of ids){
        const original=document.getElementById(id)||$(`[data-page="${id}"],[data-list="${id}"]`);
        if(!original||original.closest("[hidden]"))continue;
        const b=document.createElement("button");
        b.className="btn secondary";b.textContent=original.textContent.trim();
        b.onclick=()=>{sheet.close();original.click()};
        host.append(b);
      }
      sheet.showModal();
    };
    $("#nav").innerHTML = Object.entries(cats)
      .map(
        ([k, v]) =>
          `<button data-page="${k}"><span class="sidebar-icon" aria-hidden="true">${v[0]}</span><span class="sidebar-label">${v[1]}</span></button>`,
      )
      .join("");
    $("#nav").onclick = (e) => {
      const b = e.target.closest("[data-page]");
      if (b) go(b.dataset.page);
    };
    document
      .querySelectorAll("[data-list]")
      .forEach((b) => (b.onclick = () => go("home", b.dataset.list)));
    $("#search").oninput = (e) => {
      const value = e.target.value;
      app.timers.clearTimeout(store.searchDebounce);
      store.searchDebounce = app.timers.setTimeout(() => {
        store.query = value;
        app.actions.render();
      }, 200);
    };
    $("#add").onclick = () =>
      app.actions.isLedgerPage()
        ? app.actions.newLedgerEntry()
        : app.actions.milestoneMemoryRoute()
          ? app.actions.focusMilestoneMemoryForm()
          : app.actions.isMilestonePage()
            ? app.actions.openMilestones()
            : app.actions.isMoodPage()
              ? app.actions.openMoodComposer(store.together.kind)
              : app.actions.openForm();
  }
  return {
    go,
    detailId,
    openDetails,
    leaveDetails,
    initNavigation,
  };
}
