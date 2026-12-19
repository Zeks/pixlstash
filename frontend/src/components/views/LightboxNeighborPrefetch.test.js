// The lightbox's neighbour warm-up: the stage shows the ORIGINAL file, so a
// first view of each picture is a cold fetch plus a full decode (the
// half-second-plus a lightbox step feels - the filmstrip's small thumbs do
// none of that work for the stage). While the picture on screen has settled,
// hidden fetches warm the browser's HTTP cache with the pictures around it,
// so a step costs the decode only. These tests record what the component
// asks for instead of fetching anything.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { enableAutoUnmount, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";

// Imported statically, not lazily inside the tests. `vi.mock` is hoisted
// above every import, so a lazy import buys no mock ordering. It only moves
// the cost of compiling this SFC inside the first test's timeout.
import Lightbox from "./Lightbox.vue";

// A test that fails mid-way must not leave a mounted lightbox behind: its
// window-level keydown listener would answer every later test in this file.
enableAutoUnmount(afterEach);

vi.mock("../../utils/apiClient", async () => {
  const { ref } = await import("vue");
  return {
    API_BASE_URL: "/api/v1",
    onSessionReset: () => () => {},
    sessionContext: { value: null },
    apiClient: {
      get: vi.fn(async () => ({ data: [] })),
      post: vi.fn(),
      delete: vi.fn(),
    },
    appendShareToken: (u) => u,
    isReadOnly: ref(false),
    setRequestClientId: vi.fn(),
  };
});

const STUBS = {
  RailTags: true,
  LightboxFilmstrip: true,
  LightboxDescriptionPanel: true,
  AddToEntityControl: true,
  CharacterEditor: true,
  StarRatingOverlay: true,
  PluginParametersUI: true,
  LightboxActionReceipt: true,
  "v-icon": true,
  "v-menu": true,
  "v-tooltip": true,
};

const flush = () => new Promise((r) => setTimeout(r, 0));

// jsdom's Image fetches nothing and fires no events: stand in with a class
// that records every URL assigned to a probe.
const requested = [];
class MockImage {
  constructor() {
    this._src = "";
  }
  set src(v) {
    this._src = v;
    if (v) requested.push(v);
  }
  get src() {
    return this._src;
  }
  // The production code listens for the probe's load/error to time the warm-up
  // and read its delivery. jsdom fires none of those, so no-ops keep the tests
  // focused on which URLs are requested.
  addEventListener() {}
  removeEventListener() {}
}

const url = (id) => `http://test/pictures/${id}.png`;

async function openLightbox(images) {
  const wrapper = mount(Lightbox, {
    props: {
      open: true,
      initialImageId: images[0].id,
      allImages: images,
      backendUrl: "http://test",
      tagUpdate: { key: 0, pictureIds: [] },
      descriptionUpdate: { key: 0, pictureIds: [] },
      smartScoreUpdate: { key: 0, pictureIds: [] },
    },
    global: { stubs: STUBS },
    attachTo: document.body,
  });
  await flush();
  await flush();
  return wrapper;
}

const pics = (...ids) => ids.map((id) => ({ id, format: "png", tags: [] }));

beforeEach(() => {
  setActivePinia(createPinia());
  requested.length = 0;
  vi.stubGlobal("Image", MockImage);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Lightbox neighbour prefetch", () => {
  it("warms the pictures around the one on screen, three out, never the current one", async () => {
    const wrapper = await openLightbox(pics(10, 11, 12, 13, 14));
    // The open lands on 10, the list's left edge: only forward exists.
    expect(requested).toEqual([url(11), url(12), url(13)]);
    expect(requested).not.toContain(url(10));
    // The load that follows the paint re-asks and books nothing new.
    await wrapper.find(".lightbox-img").trigger("load");
    expect(requested).toEqual([url(11), url(12), url(13)]);
  });

  it("does not ask for a URL it already warmed, and warms both directions from the middle", async () => {
    const wrapper = await openLightbox(pics(10, 11, 12, 13, 14));
    expect(requested).toEqual([url(11), url(12), url(13)]);

    // Step to the middle: 11 and 12 are already booked, so only 14 and 10
    // are new - nearest first.
    wrapper.vm.setLightboxImageById(12);
    await flush();
    expect(requested).toEqual([url(11), url(12), url(13), url(14), url(10)]);

    // Step on: 13's radius is fully booked, nothing new is asked, and 13
    // itself was asked exactly once (as a neighbour, never as the target).
    wrapper.vm.setLightboxImageById(13);
    await flush();
    expect(requested).toEqual([url(11), url(12), url(13), url(14), url(10)]);
    expect(requested.filter((u) => u === url(13))).toEqual([url(13)]);
  });

  it("stops at the list's ends and skips a video", async () => {
    const wrapper = await openLightbox([
      { id: 1, format: "png", tags: [] },
      { id: 2, format: "mp4", tags: [] },
      { id: 3, format: "png", tags: [] },
    ]);
    await wrapper.find(".lightbox-img").trigger("load");
    // The video's URL is "" (a video plays, it is not prefetched as an
    // image), and 1 is the current picture. Only 3 is reachable.
    expect(requested).toEqual([url(3)]);
  });

  it("leaves a picture out while it is mid-delete", async () => {
    const wrapper = await openLightbox(pics(11, 12, 13, 14, 15));
    // The open warmed 12, 13 and 14; 15 is still unbooked.
    wrapper.vm.pendingDeletes.set("15", true);
    wrapper.vm.setLightboxImageById(12);
    await flush();
    // 12's radius reaches 15 (three out); the mid-delete keeps it out,
    // while 11, the previous picture, is a plain neighbour.
    expect(requested).toEqual([url(12), url(13), url(14), url(11)]);
  });

  it("marks the on-screen picture as the high-priority resource", async () => {
    const wrapper = await openLightbox(pics(12));
    const img = wrapper.find(".lightbox-img");
    expect(img.attributes("fetchpriority")).toBe("high");
    expect(img.attributes("decoding")).toBe("async");
  });
});
