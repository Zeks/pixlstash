// The Set picker's order: the sets this session most recently assigned
// pictures to lead the list, newest first, and everything else runs
// alphabetically. The recency is in-memory only - a page load (fresh session)
// starts alphabetical again, which the tests reset through the module's
// test hook rather than a re-import (a second module graph would carry its
// own pinia).

import { describe, it, expect, beforeEach, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { setActivePinia, createPinia } from "pinia";

vi.mock("../../utils/apiClient", async () => {
  const { ref } = await import("vue");
  return {
    API_BASE_URL: "/api/v1",
    apiClient: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
    isReadOnly: ref(false),
    onSessionReset: () => () => {},
    sessionContext: ref(null),
  };
});
vi.mock("../../api/pictureSets", () => ({
  listPictureSets: vi.fn(async () => SETS),
  getPictureSetMembership: vi.fn(async () => ({})),
  bulkAddPicturesToSet: vi.fn(async () => ({ added: 1 })),
  removePictureFromSet: vi.fn(),
}));
vi.mock("../../api/characters", () => ({
  listCharacters: vi.fn(async () => []),
  getCharacterMembership: vi.fn(async () => ({ character_assignments: {} })),
  addCharacterFaces: vi.fn(),
  removeCharacterFaces: vi.fn(),
  characterThumbnailUrl: (id) => `/thumb/${id}`,
}));
vi.mock("../../api/projects", () => ({
  listProjects: vi.fn(async () => []),
  getProjectMembership: vi.fn(async () => ({})),
}));

import AddToEntityControl, { __resetRecentSetsForTests } from "./AddToEntityControl.vue";

// Deliberately NOT alphabetical: the menu's order is what is under test.
const SETS = [
  { id: 11, name: "Zeta finals" },
  { id: 2, name: "B-roll" },
  { id: 7, name: "Midnight renders" },
  { id: 4, name: "Alpha shots" },
];

beforeEach(() => {
  setActivePinia(createPinia());
  __resetRecentSetsForTests();
});

async function openPicker() {
  const wrapper = mount(AddToEntityControl, {
    props: {
      type: "set",
      subjectIds: ["10", "11"],
      backendUrl: "http://x",
    },
    global: {
      stubs: { "v-icon": true, Tooltip: true, teleport: true },
    },
    attachTo: document.body,
  });
  await wrapper.find(".ate-btn").trigger("click");
  await flushPromises();
  return wrapper;
}

/** The set rows in list order. */
const names = (el) =>
  el.findAll('[role="option"] .ate-item-name').map((n) => n.text());

async function assign(wrapper, setName) {
  const row = wrapper
    .findAll('[role="option"]')
    .find((o) => o.find(".ate-item-name").text() === setName);
  expect(row, `row for ${setName}`).toBeTruthy();
  await row.trigger("click");
  await flushPromises();
}

describe("the set picker's order", () => {
  it("runs alphabetically when nothing has been used this session", async () => {
    const wrapper = await openPicker();
    expect(names(wrapper)).toEqual([
      "Alpha shots",
      "B-roll",
      "Midnight renders",
      "Zeta finals",
    ]);
    wrapper.unmount();
  });

  it("leads with the recently assigned sets, newest first, the rest alphabetical", async () => {
    const wrapper = await openPicker();
    await assign(wrapper, "Midnight renders");
    wrapper.unmount();

    // The order survives the menu's own remounts: it is session state, not
    // component state.
    const again = await openPicker();
    expect(names(again)).toEqual([
      "Midnight renders",
      "Alpha shots",
      "B-roll",
      "Zeta finals",
    ]);

    await assign(again, "Alpha shots");
    again.unmount();

    const third = await openPicker();
    expect(names(third)).toEqual([
      "Alpha shots",
      "Midnight renders",
      "B-roll",
      "Zeta finals",
    ]);
    third.unmount();
  });

  it("re-adding a set moves it to the top once, not twice", async () => {
    const wrapper = await openPicker();
    await assign(wrapper, "B-roll");
    await assign(wrapper, "Zeta finals");
    wrapper.unmount();

    const again = await openPicker();
    expect(names(again)).toEqual([
      "Zeta finals",
      "B-roll",
      "Alpha shots",
      "Midnight renders",
    ]);
    // B-roll is checked after the first add; click removes, click re-adds and
    // must land at the top with a single row for it.
    await assign(again, "B-roll");
    await assign(again, "B-roll");
    again.unmount();

    const third = await openPicker();
    expect(names(third)).toEqual([
      "B-roll",
      "Zeta finals",
      "Alpha shots",
      "Midnight renders",
    ]);
    expect(names(third).filter((n) => n === "B-roll")).toHaveLength(1);
    third.unmount();
  });

  it("starts alphabetical again after a page load", async () => {
    const wrapper = await openPicker();
    await assign(wrapper, "Zeta finals");
    wrapper.unmount();

    // A page load: the in-memory order is gone.
    __resetRecentSetsForTests();
    const fresh = await openPicker();
    expect(names(fresh)).toEqual([
      "Alpha shots",
      "B-roll",
      "Midnight renders",
      "Zeta finals",
    ]);
    fresh.unmount();
  });
});
