// The "Hidden sets" grid filter and the lightbox's frozen navigation backbone.
//
// The filter is the one grid filter the grid derives client-side (the marks
// live in a local config file), and the left sidebar - with the set menu's
// "Hidden set" toggle - stays visible under the non-detached lightbox. So the
// exclusion can move while the lightbox is open: the grid's own rebuild drops
// or restores rows in the live list, but the snapshot the lightbox froze on
// open kept walking the sequence it captured, so pictures that were hidden in
// the meantime still turned up under the filmstrip and ← and →.
//
// These tests drive the ACTUAL Lightbox: the store moves while it is open,
// and the `allImages` prop is replaced with what the grid's own rebuild
// (`rebuildGridImagesFromLastFetch`) would produce for that state.

import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";

// `AppInspector`'s tab band renders a `VIcon` imported from the Vuetify barrel
// (#1313 gave the lightbox pane Info | Recipe tabs), and this suite mounts the
// overlay without the Vuetify plugin. Stub the barrel, per
// `testing/vuetifyStubs.js`: nothing here needs Vuetify's real behaviour.
vi.mock("vuetify/components", async () => {
  const { vuetifyComponentStubs } = await import("../../testing/vuetifyStubs");
  return vuetifyComponentStubs();
});

import { enableAutoUnmount, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";

import Lightbox from "./Lightbox.vue";
import { useFilterStore } from "../../stores/useFilterStore";
import { useHiddenSetsStore } from "../../stores/useHiddenSetsStore";

// A test that fails mid-way must not leave a mounted lightbox behind: its
// window-level keydown listener would answer every later test in this file.
enableAutoUnmount(afterEach);

const getMock = vi.fn(async () => ({ data: [] }));

vi.mock("../../utils/apiClient", () => ({
  API_BASE_URL: "/api/v1",
  onSessionReset: () => () => {},
  sessionContext: { value: null },
  apiClient: { get: (...a) => getMock(...a), post: vi.fn(), delete: vi.fn() },
  appendShareToken: (u) => u,
  isReadOnly: { value: false },
}));

const STUBS = {
  RailTags: true,
  LightboxFilmstrip: true,
  LightboxDescriptionPanel: true,
  AddToEntityControl: true,
  CharacterEditor: true,
  StarRatingOverlay: true,
  PluginParametersUI: true,
  ProgressOverlay: true,
  VTooltip: true,
  RailPicture: {
    name: "RailPicture",
    props: ["image"],
    template: "<div class='meta'></div>",
  },
};

// Four pictures; 2 and 3 are in set 5, which the tests mark hidden.
const IMAGES = [
  { id: 1, set_ids: [] },
  { id: 2, set_ids: [5] },
  { id: 3, set_ids: [5] },
  { id: 4, set_ids: [9] },
];
// What the grid's rebuild leaves for this state: set 5's pictures out.
const FILTERED = IMAGES.filter((img) => !img.set_ids.includes(5));

const flush = () => new Promise((r) => setTimeout(r, 0));

async function openLightboxOn(imageId) {
  const wrapper = mount(Lightbox, {
    props: {
      open: false,
      initialImageId: imageId,
      allImages: IMAGES,
      backendUrl: "http://test",
      tagUpdate: { key: 0, pictureIds: [] },
      descriptionUpdate: { key: 0, pictureIds: [] },
      smartScoreUpdate: { key: 0, pictureIds: [] },
    },
    global: { stubs: STUBS },
  });
  await wrapper.setProps({ open: true });
  await flush();
  await flush();
  return wrapper;
}

const currentId = (wrapper) => wrapper.vm.currentPicture()?.id;
const position = (wrapper) => wrapper.find(".lightbox-position").text();

beforeEach(() => {
  setActivePinia(createPinia());
  getMock.mockClear();
});

describe("Lightbox and the 'Hidden sets' filter", () => {
  it("moves on when the picture on screen is the one that becomes hidden", async () => {
    const wrapper = await openLightboxOn(2);
    expect(currentId(wrapper)).toBe(2);
    expect(position(wrapper)).toBe("2 of 4");

    // The set menu's "Hidden set" toggle, from the sidebar, while it is open.
    const filterStore = useFilterStore();
    const hiddenSetsStore = useHiddenSetsStore();
    filterStore.hiddenSetsFilter = true;
    hiddenSetsStore.ids = [5];
    await wrapper.setProps({ allImages: FILTERED });
    await flush();
    await flush();

    // 3 is excluded too, so the survivor is the next non-hidden picture: 4.
    expect(currentId(wrapper)).toBe(4);
    expect(position(wrapper)).toBe("2 of 2");
  });

  it("keeps the picture on screen when it survives, and drops the rest", async () => {
    const wrapper = await openLightboxOn(1);
    expect(position(wrapper)).toBe("1 of 4");

    const filterStore = useFilterStore();
    const hiddenSetsStore = useHiddenSetsStore();
    filterStore.hiddenSetsFilter = true;
    hiddenSetsStore.ids = [5];
    await wrapper.setProps({ allImages: FILTERED });
    await flush();
    await flush();

    expect(currentId(wrapper)).toBe(1);
    expect(position(wrapper)).toBe("1 of 2");
  });

  it("restores the pictures when the mark comes off", async () => {
    const wrapper = await openLightboxOn(1);
    const filterStore = useFilterStore();
    const hiddenSetsStore = useHiddenSetsStore();
    filterStore.hiddenSetsFilter = true;
    hiddenSetsStore.ids = [5];
    await wrapper.setProps({ allImages: FILTERED });
    await flush();
    await flush();
    expect(position(wrapper)).toBe("1 of 2");

    hiddenSetsStore.ids = [];
    await wrapper.setProps({ allImages: IMAGES });
    await flush();
    await flush();

    expect(position(wrapper)).toBe("1 of 4");
  });

  it("drops them again when the filter itself turns off and back on", async () => {
    const wrapper = await openLightboxOn(1);
    const filterStore = useFilterStore();
    const hiddenSetsStore = useHiddenSetsStore();
    hiddenSetsStore.ids = [5];
    filterStore.hiddenSetsFilter = true;
    await wrapper.setProps({ allImages: FILTERED });
    await flush();
    await flush();
    expect(position(wrapper)).toBe("1 of 2");

    filterStore.hiddenSetsFilter = false;
    await wrapper.setProps({ allImages: IMAGES });
    await flush();
    await flush();
    expect(position(wrapper)).toBe("1 of 4");

    filterStore.hiddenSetsFilter = true;
    await wrapper.setProps({ allImages: FILTERED });
    await flush();
    await flush();
    expect(position(wrapper)).toBe("1 of 2");
  });

  it("lets marks move while the filter is off, with no effect", async () => {
    const wrapper = await openLightboxOn(2);
    const hiddenSetsStore = useHiddenSetsStore();
    hiddenSetsStore.ids = [5];
    // The grid's own rebuild is a no-op while the filter is off, so the list
    // is replaced by itself.
    await wrapper.setProps({ allImages: IMAGES });
    await flush();
    await flush();

    expect(currentId(wrapper)).toBe(2);
    expect(position(wrapper)).toBe("2 of 4");
  });
});
