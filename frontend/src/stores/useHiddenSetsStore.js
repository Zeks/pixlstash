// useHiddenSetsStore.js - which picture sets the owner has marked hidden.
//
// A set can be marked hidden from the sidebar's set menu (the "Hidden set"
// row). The ids persist on the server in a per-library config file beside the
// vault (GET/PUT /picture_sets/hidden), never in the database. The mark feeds
// one surface: the "Hidden sets" grid filter, which leaves the set's pictures
// out of the grid. It does not touch how a card is drawn: a picture that IS
// shown still draws the set's tab, hidden or not. The mark's two readers - the
// set menu's check mark and that filter - both need a cheap, shared answer to
// "is this set hidden", so the ids live in one small store rather than in each
// caller.
//
// Not to be confused with the model shelf's hidden workflow sets
// (#1869, PUT /models/workflow-sets/hidden): those hide shelf sets in the
// model grid; these hide picture sets in the picture grid.

import { ref, computed, onScopeDispose } from "vue";
import { defineStore } from "pinia";
import { getHiddenSetIds, setHiddenSets } from "../api/pictureSets";
import { onSessionReset } from "../utils/apiClient";

export const useHiddenSetsStore = defineStore("hiddenSets", () => {
  // The ids the active library marks hidden, as the server's answer keeps
  // them: sorted, unique, ints.
  const ids = ref([]);

  const idSet = computed(() => new Set(ids.value.map(Number)));

  function isHidden(setId) {
    if (setId == null) return false;
    return idSet.value.has(Number(setId));
  }

  // True when a picture row carries a membership in a hidden set: the
  // "Hidden sets" grid filter drops exactly these rows.
  function pictureInHiddenSet(img) {
    if (!ids.value.length) return false;
    const setIds = img?.set_ids || [];
    for (const id of setIds) {
      if (idSet.value.has(Number(id))) return true;
    }
    return false;
  }

  // Coalesce overlapping refreshes: the sidebar's check marks and the grid's
  // "Hidden sets" filter ask on the same triggers, one tiny file read.
  let inFlight = false;
  let refetchQueued = false;

  // Bumped by reset(). The read is a scope-aware list, so a response that was
  // already on the wire when the session changed describes the PREVIOUS
  // one's marks: tagging each request with the epoch it started in lets the
  // late response be dropped instead of written into the new session.
  let epoch = 0;

  async function fetch() {
    if (inFlight) {
      refetchQueued = true;
      return;
    }
    inFlight = true;
    const requestEpoch = epoch;
    try {
      const data = (await getHiddenSetIds()) ?? {};
      if (requestEpoch !== epoch) return;
      ids.value = Array.isArray(data.hidden_set_ids)
        ? data.hidden_set_ids.map(Number)
        : [];
    } catch (e) {
      // The mark is a display preference: a failed refresh keeps the last
      // known state rather than un-checking every row.
      console.warn("useHiddenSetsStore: failed to load hidden sets", e);
    }
    // A reset in flight invalidates this request: its answer is the previous
    // session's, and the reset already cleared `inFlight`, so only a request
    // that started and ended in the same session frees the slot again.
    if (requestEpoch === epoch) {
      inFlight = false;
      if (refetchQueued) {
        refetchQueued = false;
        fetch();
      }
    }
  }

  // Mark one set hidden or shown. The optimistic write keeps the menu check
  // snappy; the server's answer (every set hidden now) is the correction, and
  // a failure re-reads so two windows cannot drift apart.
  async function toggle(setId) {
    const id = Number(setId);
    if (!Number.isFinite(id) || !id) return;
    const nowHidden = !isHidden(id);
    ids.value = nowHidden
      ? [...ids.value, id].sort((a, b) => a - b)
      : ids.value.filter((v) => v !== id);
    try {
      const data = (await setHiddenSets([id], nowHidden)) ?? {};
      ids.value = Array.isArray(data.hidden_set_ids)
        ? data.hidden_set_ids.map(Number)
        : ids.value;
    } catch (e) {
      await fetch();
      throw e;
    }
  }

  /**
   * Drop the cached ids on every auth-context transition.
   *
   * The epoch bump is the load-bearing half: without it a read that was
   * already on the wire would repopulate `ids` moments after the clear.
   */
  function reset() {
    epoch += 1;
    inFlight = false;
    refetchQueued = false;
    ids.value = [];
  }

  // Logout / login / share-token entry all funnel through the one chokepoint
  // in apiClient, so there is no second mechanism to keep in sync (issue #655).
  const unsubscribeSessionReset = onSessionReset(reset);
  onScopeDispose(() => unsubscribeSessionReset());

  return {
    ids,
    idSet,
    isHidden,
    pictureInHiddenSet,
    fetch,
    toggle,
    reset,
  };
});
