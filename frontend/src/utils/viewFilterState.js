// The detached Lightbox window (#3331) is a fresh instance of the app. It
// restores its *view* (person / set / project / folder) from the URL and its
// *sort* from the server config, but the filter store is in-memory only: the
// Filters menu writes nothing to the route or the config. A filtered grid -
// e.g. "Score: unscored" - opened on display 2 therefore fetches its filmstrip
// with no filters at all and lists every picture the unfiltered grid would.
//
// This module carries the grid's filter (and sort) state in the window's URL
// as a single `vfs` query param, next to the existing `rseed`. The window
// hydrates its stores from it on load (useViewStore), and the main window
// re-sends it when the state changes while the window is up, so the filmstrip
// tracks the grid's filters and sort rather than silently ignoring them.

import { useFilterStore } from "../stores/useFilterStore";
import { useSortStore } from "../stores/useSortStore";

/** The query param that carries the serialized view filter/sort state. */
export const VIEW_STATE_QUERY = "vfs";

// URL-safe base64: the token sits in a query string, where `+`, `/` and `=`
// would otherwise need percent-encoding on every navigation.
function toToken(obj) {
  const json = JSON.stringify(obj);
  const b64 = btoa(unescape(encodeURIComponent(json)));
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromToken(token) {
  if (!token) return null;
  try {
    let b64 = String(token).replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    const json = decodeURIComponent(escape(atob(b64)));
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The filter + sort state the grid is currently showing, as a `vfs` token.
 *
 * The whole filter `$state` is carried (so a filter added later rides along
 * for free); the sort carries only the fields that shape the query, skipping
 * the option lists and the random-toggle "previous" values that the window
 * does not need.
 */
export function buildViewStateToken() {
  const filterStore = useFilterStore();
  const sortStore = useSortStore();
  const filters = { ...filterStore.$state };
  const sort = {
    selectedSort: sortStore.selectedSort,
    selectedDescending: sortStore.selectedDescending,
    selectedSimilarityCharacter: sortStore.selectedSimilarityCharacter,
    stackThreshold: sortStore.stackThreshold,
    randomSeed: sortStore.randomSeed,
  };
  return toToken({ filters, sort });
}

/**
 * Apply a `vfs` token to the filter and sort stores. Returns true when the
 * token parsed and wrote state, false for a missing or invalid token.
 */
export function applyViewStateToken(token) {
  const state = fromToken(token);
  if (!state) return false;
  const filterStore = useFilterStore();
  const sortStore = useSortStore();
  if (state.filters && typeof state.filters === "object") {
    for (const key of Object.keys(state.filters)) {
      if (key in filterStore.$state) filterStore[key] = state.filters[key];
    }
  }
  if (state.sort && typeof state.sort === "object") {
    const sort = state.sort;
    if (typeof sort.selectedSort === "string")
      sortStore.selectedSort = sort.selectedSort;
    if (typeof sort.selectedDescending === "boolean")
      sortStore.selectedDescending = sort.selectedDescending;
    if (sort.selectedSimilarityCharacter != null)
      sortStore.selectedSimilarityCharacter = sort.selectedSimilarityCharacter;
    if (sort.stackThreshold != null) sortStore.stackThreshold = sort.stackThreshold;
    if (sort.randomSeed != null) sortStore.randomSeed = sort.randomSeed;
  }
  return true;
}
