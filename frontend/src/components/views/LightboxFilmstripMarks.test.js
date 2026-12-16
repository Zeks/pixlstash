// The filmstrip's temporary marker: a double-click on a thumb places a small
// coloured dot in its top-right corner, and X places the same dot on the
// picture on screen; another double-click, or another X, takes it away, and
// the lightbox's close clears every mark - a reading aid for this session
// only, never stored.

import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

vi.mock("vuetify/components", async () => {
  const { vuetifyComponentStubs } = await import("../../testing/vuetifyStubs");
  return vuetifyComponentStubs();
});

import { enableAutoUnmount, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";

import Lightbox from "./Lightbox.vue";
import LightboxFilmstrip from "./LightboxFilmstrip.vue";

enableAutoUnmount(afterEach);

vi.mock("../../utils/apiClient", async () => ({
  API_BASE_URL: "/api/v1",
  onSessionReset: () => () => {},
  sessionContext: { value: null },
  apiClient: {
    get: vi.fn(async () => ({ data: [] })),
    post: vi.fn(async () => ({ data: {} })),
    patch: vi.fn(async () => ({ data: {} })),
    put: vi.fn(async () => ({ data: {} })),
    delete: vi.fn(async () => ({ data: {} })),
  },
  appendShareToken: (u) => u,
  isReadOnly: { value: false },
}));

const STUBS = {
  RailTags: true,
  // Closing the lightbox calls into the description panel.
  LightboxDescriptionPanel: {
    template: "<div></div>",
    methods: { cancelEditDescription() {}, resetCopyState() {} },
  },
  LightboxRecipePanel: true,
  AddToEntityControl: true,
  CharacterEditor: true,
  StarRatingOverlay: true,
  PluginParametersUI: true,
  ProgressOverlay: true,
  VTooltip: true,
  LightboxEditPanel: true,
  // The real strip: this feature is its dot.
  LightboxFilmstrip: false,
};

const flush = () => new Promise((r) => setTimeout(r, 0));

const IMAGES = [
  { id: 7, tags: [], format: "png" },
  { id: 5, tags: [], format: "png" },
  { id: 3, tags: [], format: "png" },
];

async function openLightbox() {
  const wrapper = mount(Lightbox, {
    props: {
      open: false,
      initialImageId: 7,
      allImages: IMAGES,
      backendUrl: "http://test",
      tagUpdate: { key: 0, pictureIds: [] },
      descriptionUpdate: { key: 0, pictureIds: [] },
      smartScoreUpdate: { key: 0, pictureIds: [] },
      comfyuiConfigured: false,
    },
    global: { stubs: STUBS },
  });
  await wrapper.setProps({ open: true });
  await flush();
  await flush();
  return wrapper;
}

const marks = (wrapper) => wrapper.findAll(".filmstrip-mark-dot");

beforeEach(() => {
  setActivePinia(createPinia());
});

describe("the filmstrip's temporary mark", () => {
  it("hands a double-click on a thumb to the lightbox", async () => {
    const strip = mount(LightboxFilmstrip, {
      props: { items: IMAGES.map((img, i) => ({ ...img, index: i })) },
      global: { stubs: { "v-icon": true, "transition-group": false } },
    });
    await strip.findAll(".filmstrip-thumb")[1].trigger("dblclick");
    expect(strip.emitted("toggle-mark").map(([item]) => item.id)).toEqual([5]);
  });

  it("draws the dot only on a marked thumb", () => {
    const strip = mount(LightboxFilmstrip, {
      props: {
        items: [
          { id: 7, index: 0, markVisible: true },
          { id: 5, index: 1 },
        ],
      },
      global: { stubs: { "v-icon": true, "transition-group": false } },
    });
    const thumbs = strip.findAll(".filmstrip-thumb");
    expect(thumbs[0].find(".filmstrip-mark-dot").exists()).toBe(true);
    expect(thumbs[1].find(".filmstrip-mark-dot").exists()).toBe(false);
  });

  it("places the dot on a double-click and takes it away on another", async () => {
    const wrapper = await openLightbox();
    expect(wrapper.findAll(".filmstrip-thumb").length).toBeGreaterThan(0);
    await wrapper.findAll(".filmstrip-thumb")[0].trigger("dblclick");
    await flush();
    expect(marks(wrapper)).toHaveLength(1);
    await wrapper.findAll(".filmstrip-thumb")[0].trigger("dblclick");
    await flush();
    expect(marks(wrapper)).toHaveLength(0);
  });

  it("toggles the dot on the picture on screen with X", async () => {
    const wrapper = await openLightbox();
    const pressX = (init) =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "x", ...init }));
    pressX();
    await flush();
    expect(marks(wrapper)).toHaveLength(1);
    // The dot sits on the picture on screen's own thumb.
    expect(
      wrapper.find(".filmstrip-thumb--active").find(".filmstrip-mark-dot").exists(),
    ).toBe(true);
    // Ctrl+X is the browser's Cut, not a marker: the bare press's dot stays.
    pressX({ ctrlKey: true });
    await flush();
    expect(marks(wrapper)).toHaveLength(1);
    pressX();
    await flush();
    expect(marks(wrapper)).toHaveLength(0);
  });

  it("marks the picture X follows to, not the one it left", async () => {
    const wrapper = await openLightbox();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    await flush();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
    await flush();
    expect(marks(wrapper)).toHaveLength(1);
    const active = wrapper.find(".filmstrip-thumb--active");
    expect(active.find(".filmstrip-mark-dot").exists()).toBe(true);
    expect(
      wrapper
        .findAll(".filmstrip-thumb")[0]
        .find(".filmstrip-mark-dot")
        .exists(),
    ).toBe(false);
  });

  it("clears every mark when the lightbox closes", async () => {
    const wrapper = await openLightbox();
    await wrapper.findAll(".filmstrip-thumb")[0].trigger("dblclick");
    await wrapper.findAll(".filmstrip-thumb")[1].trigger("dblclick");
    await flush();
    expect(marks(wrapper)).toHaveLength(2);
    await wrapper.setProps({ open: false });
    await flush();
    await wrapper.setProps({ open: true });
    await flush();
    expect(marks(wrapper)).toHaveLength(0);
  });
});
