// backgroundWork.js - the diagnostic "Pause background work" switch.
//
// A module-level ref (not a Pinia store): it is read from composables that
// run without a component context, so there is nothing to activate. While on,
// the refetches that ride on top of a delete or a navigation are skipped -
// the per-card smart-score/tag/metadata re-reads the websocket triggers, and
// the lightbox's faces/detections/recipe reads - and a delete's in-flight
// reads are orphaned by Lightbox's request counters. What remains is the
// delete itself, the sequence move, and the new picture's full image: the
// number the user is measuring.

import { ref } from "vue";

export const backgroundWorkPaused = ref(false);
