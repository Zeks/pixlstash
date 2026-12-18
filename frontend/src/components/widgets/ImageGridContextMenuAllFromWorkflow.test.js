// The grid context menu's "All from this workflow" row: it filters the grid to
// the right-clicked picture's workflow, and it is offered only where "this
// workflow" has one meaning - a single picture under the cursor. A
// multi-selection has no one workflow to name, so the row is absent there.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { setActivePinia, createPinia } from "pinia";
import { mount, flushPromises } from "@vue/test-utils";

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
vi.mock("../../api/snapshots", () => ({ hashCompareSnapshot: vi.fn() }));
vi.mock("../../api/characters", () => ({
  getCharacterName: vi.fn(),
  listCharacters: vi.fn().mockResolvedValue([]),
  getCharacterMembership: vi.fn().mockResolvedValue({
    character_assignments: {},
    pictures_with_faces: [],
  }),
  addCharacterFaces: vi.fn(),
  removeCharacterFaces: vi.fn(),
}));
vi.mock("../../api/pictureSets", () => ({
  listPictureSets: vi.fn().mockResolvedValue([]),
  getPictureSetMembership: vi.fn().mockResolvedValue({}),
  bulkAddPicturesToSet: vi.fn(),
  removePictureFromSet: vi.fn(),
}));
vi.mock("../../api/projects", () => ({
  listProjects: vi.fn().mockResolvedValue([]),
  getProjectMembership: vi.fn().mockResolvedValue({
    project_assignments: {},
    unassigned_picture_ids: [],
  }),
}));

import ImageGridContextMenu from "./ImageGridContextMenu.vue";

const REQUIRED = {
  allPicturesId: "ALL",
  unassignedPicturesId: "UNASSIGNED",
  scrapheapPicturesId: "SCRAPHEAP",
  backendUrl: "http://x",
};

const TooltipStub = {
  name: "Tooltip",
  props: ["text", "activator"],
  template:
    '<span class="tip" :data-text="text"><slot name="activator" :props="{}" /></span>',
};

beforeEach(() => {
  setActivePinia(createPinia());
  // The menu teleports to <body>; clear any a previous mount left so
  // menuEl() reads the menu this test mounted, not a stale one.
  document.querySelectorAll(".image-ctx-menu").forEach((el) => el.remove());
});

async function mountMenu({ selectedImageIds, contextImage }) {
  const wrapper = mount(ImageGridContextMenu, {
    props: {
      ...REQUIRED,
      visible: true,
      selectedImageIds,
      selectedCharacter: "ALL",
      contextImage,
    },
    attachTo: document.body,
    global: { stubs: { "v-icon": true, Tooltip: TooltipStub } },
  });
  await flushPromises();
  return wrapper;
}

const menuEl = () => document.querySelector(".image-ctx-menu");

// The one .ctx-item whose text is the row's label.
const row = (menu) =>
  Array.from(menu.querySelectorAll(".ctx-item")).find((el) =>
    /All from this workflow/.test(el.textContent || ""),
  );

describe('grid context menu "All from this workflow"', () => {
  it("is offered for one picture under the cursor", async () => {
    const wrapper = await mountMenu({
      selectedImageIds: ["10"],
      contextImage: { id: 10 },
    });
    expect(row(menuEl())).toBeTruthy();
    wrapper.unmount();
  });

  it("clicking it closes the menu and emits the picture id", async () => {
    const wrapper = await mountMenu({
      selectedImageIds: ["10"],
      contextImage: { id: 10 },
    });
    row(menuEl()).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushPromises();
    expect(wrapper.emitted("close")).toBeTruthy();
    expect(wrapper.emitted("all-from-workflow")).toEqual([[10]]);
    wrapper.unmount();
  });

  it("is absent for a multi-selection - there is no one workflow to name", async () => {
    const wrapper = await mountMenu({
      selectedImageIds: ["10", "11"],
      contextImage: { id: 10 },
    });
    expect(row(menuEl())).toBeUndefined();
    wrapper.unmount();
  });

  it("is absent when there is no picture under the cursor", async () => {
    const wrapper = await mountMenu({
      selectedImageIds: ["10"],
      contextImage: null,
    });
    expect(row(menuEl())).toBeUndefined();
    wrapper.unmount();
  });
});
