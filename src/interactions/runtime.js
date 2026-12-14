// 互动功能的成员门禁、数据读取、生命周期与实时协调。
import { $, toast } from "../core/dom.js";
import { friendlyError } from "../core/errors.js";
export function createInteractionsRuntime(app) {
  const store = app.state;
  function resetTogether() {
    app.actions.stopMilestoneMemories();
    app.actions.closeMoodLetter();
    app.actions.disposeStarBottles();
    store.together.version++;
    if (store.together.channel && store.cloud) {
      void store.cloud.removeChannel(store.together.channel);
      store.together.channel = null;
    }
    app.timers.clearTimeout(store.together.timer);
    Object.assign(store.together, {
      member: false,
      ready: false,
      error: "",
      milestones: [],
      moods: [],
      reads: new Set(),
      notifications: [],
      busy: false,
    });
    for (const id of ["milestoneDialog", "moodDialog", "messageDialog"]) {
      const dialog = $("#" + id);
      if (dialog?.open) dialog.close();
    }
    if($("#journal")?.open)$("#journal").close();
    updateTogetherBadges();
    if (app.actions.isMoodPage() || app.actions.isMilestonePage()) {
      $("#content").innerHTML = '<p class="empty">请先登录并加入共享空间。</p>';
    }
  }
  function socialError(error) {
    return /PGRST202|PGRST205|schema cache|does not exist/.test(
      String(error?.code || "") + " " + String(error?.message || error),
    )
      ? "新功能尚未启用，请在 Supabase SQL Editor 执行 05-together-features.sql，然后刷新。"
      : friendlyError(error);
  }
  function updateTogetherBadges() {
    const visible = !!store.cloudUser && store.together.member;
    for (const id of ["togetherNav", "messageButton"]) {
      const node = $("#" + id);
      if (node) node.hidden = !visible;
    }
    const moodsBadge = $("#moodsUnread"),
      moodsCount =
        app.actions.moodUnread("happy").length +
        app.actions.moodUnread("sad").length;
    if (moodsBadge) {
      moodsBadge.textContent = moodsCount > 99 ? "99+" : moodsCount;
      moodsBadge.hidden = !moodsCount;
    }
    const milestoneBadge = $("#milestonesUnread"),
      milestoneCount = store.together.notifications.filter(
        (n) => n.item_cat === "milestone" && !n.read_at,
      ).length;
    if (milestoneBadge) {
      milestoneBadge.textContent = milestoneCount > 99 ? "99+" : milestoneCount;
      milestoneBadge.hidden = !milestoneCount;
    }
    const count = store.together.notifications.filter((n) => !n.read_at).length,
      badge = $("#messageUnread");
    if (badge) {
      badge.textContent = count > 99 ? "99+" : count;
      badge.hidden = !count;
    }
    const hint = $("#togetherHint");
    if (hint) hint.textContent = store.together.error;
    for (const id of ["moodBottles", "milestonesNav", "messageButton"]) {
      const button = $("#" + id);
      if (button) button.disabled = !store.together.ready;
    }
    // 更新红点时不重绘整页，避免地图、上传和用户正在输入的内容丢失。
    if (typeof document.querySelectorAll === "function")
      document
        .querySelectorAll("#content [data-id], #content [data-milestone-id]")
        .forEach((card) => {
          const old = card.querySelector(".item-unread");
          if (old) old.remove();
          if (
            app.actions.unreadItem(card.dataset.id || card.dataset.milestoneId)
          )
            card.insertAdjacentHTML(
              "afterbegin",
              app.actions.itemUnreadBadge(
                card.dataset.id || card.dataset.milestoneId,
              ),
            );
        });
  }
  async function moodPages(){
    const data=[];
    for(let start=0;;start+=500){
      const page=await store.cloud.from("mood_entries").select("id,kind,content,created_by,created_at")
        .eq("shared_id",app.config.SHARED_ID).order("created_at",{ascending:false}).order("id",{ascending:false}).range(start,start+499);
      if(page.error) throw page.error;
      data.push(...page.data);
      if(page.data.length<500)return {data};
    }
  }
  async function loadTogether(
    options = {
      milestones: true,
    },
  ) {
    if (!store.cloudUser || !store.cloud) return;
    const epoch = store.cloudEpoch,
      version = ++store.together.version,
      uid = store.cloudUser.id;
    try {
      const membership = await store.cloud
        .from("shared_members")
        .select("user_id")
        .eq("shared_id", app.config.SHARED_ID)
        .eq("user_id", uid);
      if (membership.error) throw membership.error;
      if (epoch !== store.cloudEpoch || version !== store.together.version)
        return;
      if (!membership.data?.length) {
        resetTogether();
        return;
      }
      store.together.member = true;
      app.actions.remindBackup();
      updateTogetherBadges();
      const [moods, notifications, milestones] = await Promise.all([
        moodPages(),
        app.actions.allNotifications(),
        options.milestones
          ? app.actions.allMilestones()
          : Promise.resolve(null),
      ]);
      if (moods.error) throw moods.error;
      if (milestones?.error) throw milestones.error;
      const ids = (moods.data || []).map((m) => m.id);
      const reads={data:[]};
      for(let i=0;i<ids.length;i+=100){
        if(epoch!==store.cloudEpoch||version!==store.together.version)return;
        const page=await store.cloud.from("mood_reads").select("mood_id").eq("user_id",uid).in("mood_id",ids.slice(i,i+100));
        if(page.error)throw page.error;
        reads.data.push(...page.data);
      }
      if (epoch !== store.cloudEpoch || version !== store.together.version)
        return;
      store.together.moods = moods.data || [];
      store.together.notifications = notifications;
      store.together.reads = new Set((reads.data || []).map((r) => r.mood_id));
      if (milestones) store.together.milestones = milestones.data || [];
      store.together.ready = true;
      if(store.cloud.auth)void app.actions.checkMail();
      store.together.error = "";
      updateTogetherBadges();
      app.actions.refreshMilestoneHome();
      app.actions.refreshMilestonePage();
      app.actions.refreshMoodPage();
      if ($("#moodDialog")?.open) app.actions.renderBottleContents();
      if ($("#messageDialog")?.open) app.actions.renderMessages();
      if (!store.together.channel) {
        const reload = () => {
          if (epoch !== store.cloudEpoch) return;
          app.timers.clearTimeout(store.together.timer);
          store.together.timer = app.timers.setTimeout(
            () => void loadTogether(),
            120,
          );
        };
        store.together.channel = store.cloud
          .channel("together-" + uid)
          .on(
            "postgres_changes",
            {
              event: "INSERT",
              schema: "public",
              table: "mood_entries",
              filter: `shared_id=eq.${app.config.SHARED_ID}`,
            },
            reload,
          )
          .on(
            "postgres_changes",
            {
              event: "INSERT",
              schema: "public",
              table: "mood_reads",
              filter: `user_id=eq.${uid}`,
            },
            reload,
          )
          .on(
            "postgres_changes",
            {
              event: "INSERT",
              schema: "public",
              table: "item_notifications",
              filter: `recipient_id=eq.${uid}`,
            },
            reload,
          )
          .on(
            "postgres_changes",
            {
              event: "UPDATE",
              schema: "public",
              table: "item_notifications",
              filter: `recipient_id=eq.${uid}`,
            },
            reload,
          )
          .subscribe((status) => {
            if (epoch !== store.cloudEpoch) return;
            if (status === "SUBSCRIBED") reload();
            if (["CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
              $("#togetherHint").textContent =
                "心情与消息连接暂时中断，重连或回到页面时会重新读取。";
            }
          });
      }
    } catch (error) {
      if (epoch === store.cloudEpoch && version === store.together.version) {
        store.together.ready = false;
        store.together.error = socialError(error);
        store.together.moods = [];
        store.together.notifications = [];
        updateTogetherBadges();
        app.actions.refreshMilestoneHome();
        app.actions.refreshMilestonePage();
        app.actions.refreshMoodPage();
      }
    }
  }
  function memberFeature() {
    if (!store.cloudUser || !store.together.member || !store.together.ready) {
      toast(store.together.error || "请先登录并加入共享空间");
      return false;
    }
    return true;
  }
  function initTogetherUI() {
    $("#milestonesNav").onclick = () => app.actions.openMilestonePage();
    $("#moodBottles").onclick = () => app.actions.openMoodPage();
    app.actions.initMoodAirmail();
    $("#messageButton").onclick = app.actions.openMessages;
    $("#milestoneForm").onsubmit = app.actions.saveMilestone;
    $("#newMilestone").onclick = app.actions.resetMilestoneForm;
    $("#milestoneRelationship").onchange = () => {
      if ($("#milestoneRelationship").checked)
        $("#milestoneRepeat").checked = true;
    };
    $("#moodForm").onsubmit = app.actions.addMood;
    for (const id of ["milestoneDialog", "moodDialog", "messageDialog"]) {
      const dialog = $("#" + id);
      dialog.querySelector("[data-social-close]").onclick = () => {
        if (!store.together.busy) dialog.close();
      };
      app.events.listen(dialog, "cancel", (event) => {
        if (store.together.busy) event.preventDefault();
      });
      app.events.listen(dialog, "click", (event) => {
        if (event.target === dialog && !store.together.busy) dialog.close();
      });
    }
    // 跨天、重回页面与恢复网络时重新读取；纪念日不建立 Realtime 订阅。
    app.events.listen(window, "online", () => {
      if (store.cloudUser) void loadTogether();
    });
    app.events.listen(document, "visibilitychange", () => {
      if (!document.hidden && store.cloudUser) void loadTogether();
    });
    app.timers.setInterval(() => {
      if (!document.hidden && store.cloudUser) {
        app.actions.refreshMilestoneHome();
        app.actions.refreshMilestonePage();
      }
    }, 60000);
  }
  return {
    resetTogether,
    socialError,
    updateTogetherBadges,
    loadTogether,
    memberFeature,
    initTogetherUI,
  };
}
