// The filmstrip's right-click menu offers "Delete unrated" only on a thumb
// that belongs to a stack, and it takes exactly the stack's members carrying
// no stars and no heart: the rated and favourited ones stay, and the delete
// never widens to a shut stack's every member (the grid's plain delete path
// would). Under the RANDOM shuffle the plain Delete is scoped the same way -
// every member is a row of its own, so the menu's Delete label counts the
// picks, not the stack.

import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

vi.mock("vuetify/components", async () => {
  const { vuetifyComponentStubs } = await import("../../testing/vuetifyStubs");
  return vuetifyComponentStubs();
});

import { enableAutoUnmount, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";

import Lightbox from "./Lightbox.vue";
import { isReadOnly } from "../../utils/apiClient";
import { useNoticeStore } from "../../stores/useNoticeStore";
import { useSortStore } from "../../stores/useSortStore";

enableAutoUnmount(afterEach);

// What `GET /stacks/{id}/pictures` answers; set by the tests that run the
// action. Set to fail by the one that drives the read's failure path.
let stackMembers = [];
let stackReadFails = false;
// What `GET /pictures?id=…&fields=grid` answers.
let gridRows = [];

const getMock = vi.fn(async (url) => {
  if (typeof url === "string" && /\/stacks\/\d+\/pictures/.test(url)) {
    if (stackReadFails) {
      const error = new Error("gone");
      error.response = { status: 404 };
      throw error;
    }
    return { data: stackMembers };
  }
  if (typeof url === "string" && url.startsWith("/pictures?id=")) {
    return { data: gridRows };
  }
  if (typeof url === "string" && url.includes("/metadata")) {
    return { data: { id: 7, tags: [] } };
  }
  return { data: [] };
});

// A real ref, so a read-only session re-renders the menu.
vi.mock("../../utils/apiClient", async () => ({
  API_BASE_URL: "/api/v1",
  onSessionReset: () => () => {},
  sessionContext: { value: null },
  apiClient: {
    get: (...a) => getMock(...a),
    post: vi.fn(async () => ({ data: {} })),
    patch: vi.fn(async () => ({ data: {} })),
    put: vi.fn(async () => ({ data: {} })),
    delete: vi.fn(async () => ({ data: {} })),
  },
  appendShareToken: (u) => u,
  isReadOnly: (await import("vue")).ref(false),
}));

const STUBS = {
  RailTags: true,
  LightboxFilmstrip: true,
  LightboxDescriptionPanel: true,
  LightboxRecipePanel: true,
  AddToEntityControl: true,
  CharacterEditor: true,
  StarRatingOverlay: true,
  PluginParametersUI: true,
  ProgressOverlay: true,
  VTooltip: true,
  LightboxEditPanel: true,
};

const flush = () => new Promise((r) => setTimeout(r, 0));

async function openOn(id, allImages) {
  const wrapper = mount(Lightbox, {
    props: {
      open: false,
      initialImageId: id,
      allImages: allImages ?? [{ id, tags: [] }],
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

beforeEach(() => {
  setActivePinia(createPinia());
  isReadOnly.value = false;
  stackMembers = [];
  stackReadFails = false;
  gridRows = [];
  getMock.mockClear();
});

// The filmstrip's right-click menu, opened on `item` at a fake thumb.
async function rightClickStrip(wrapper, item, thumb) {
  wrapper
    .findComponent({ name: "LightboxFilmstrip" })
    .vm.$emit("context-menu", item, {
      clientX: 40,
      clientY: 80,
      currentTarget: thumb,
    });
  await flush();
}
const stripMenu = () => document.body.querySelector(".filmstrip-ctx-menu");
const stripVerb = (verb) =>
  stripMenu()?.querySelector(`[data-verb="${verb}"]`) ?? null;

describe("the filmstrip menu's Delete unrated", () => {
  it("is offered only on a thumb that belongs to a stack", async () => {
    const wrapper = await openOn(7, [
      { id: 7, tags: [], format: "png" },
      { id: 5, tags: [], format: "png", stack_id: 40 },
    ]);
    const thumb = document.body.appendChild(document.createElement("button"));
    // A loose picture: nothing to prune a stack of.
    await rightClickStrip(wrapper, { id: 7, index: 0 }, thumb);
    expect(stripMenu()).not.toBeNull();
    expect(stripVerb("delete-unrated")).toBeNull();
    // The plain Delete is still there.
    expect(stripVerb("delete")).not.toBeNull();
    // A stacked thumb: the row appears. The filmstrip hands its item - the
    // row's own fields and then its display ones - so the stack travels with it.
    await rightClickStrip(wrapper, { id: 5, index: 1, stack_id: 40 }, thumb);
    expect(stripVerb("delete-unrated")).not.toBeNull();
    expect(stripVerb("delete-unrated").textContent).toContain(
      "Delete unrated",
    );
    thumb.remove();
  });

  it("is not offered in a read-only session", async () => {
    isReadOnly.value = true;
    const wrapper = await openOn(7, [
      { id: 7, tags: [], format: "png" },
      { id: 5, tags: [], format: "png", stack_id: 40 },
    ]);
    const thumb = document.body.appendChild(document.createElement("button"));
    await rightClickStrip(wrapper, { id: 5, index: 1, stack_id: 40 }, thumb);
    expect(stripMenu()).not.toBeNull();
    expect(stripVerb("delete-unrated")).toBeNull();
    expect(stripVerb("delete")).toBeNull();
    thumb.remove();
  });

  it("deletes exactly the members with no stars and no heart", async () => {
    stackMembers = [
      { id: 11, score: 0, favourite: false },
      { id: 12, score: 4, favourite: false },
      { id: 13, score: 0, favourite: true },
      { id: 14, score: null, favourite: 0 },
      { id: 15, score: undefined, favourite: undefined },
    ];
    const wrapper = await openOn(7, [
      { id: 7, tags: [], format: "png" },
      { id: 5, tags: [], format: "png", stack_id: 40 },
    ]);
    const thumb = document.body.appendChild(document.createElement("button"));
    await rightClickStrip(wrapper, { id: 5, index: 1, stack_id: 40 }, thumb);
    stripVerb("delete-unrated").click();
    await flush();
    // The whole stack was read, shut or not: the server decides who is rated.
    expect(
      getMock.mock.calls.some(
        ([url]) => String(url).includes("/stacks/40/pictures"),
      ),
    ).toBe(true);
    expect(wrapper.emitted("delete-picture")).toEqual([
      [null, { ids: [11, 14, 15], exactIds: true }],
    ]);
    expect(stripMenu()).toBeNull();
    thumb.remove();
  });

  it("says so when every member of the stack is rated or favourited", async () => {
    stackMembers = [
      { id: 11, score: 3, favourite: false },
      { id: 12, score: 0, favourite: true },
    ];
    const wrapper = await openOn(7, [
      { id: 7, tags: [], format: "png" },
      { id: 5, tags: [], format: "png", stack_id: 40 },
    ]);
    const notices = useNoticeStore();
    const info = vi.spyOn(notices, "info");
    const thumb = document.body.appendChild(document.createElement("button"));
    await rightClickStrip(wrapper, { id: 5, index: 1, stack_id: 40 }, thumb);
    stripVerb("delete-unrated").click();
    await flush();
    expect(wrapper.emitted("delete-picture")).toBeUndefined();
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0][0]).toContain("rated or favourited");
    expect(stripMenu()).toBeNull();
    thumb.remove();
  });

  it("reports a stack it cannot read", async () => {
    stackReadFails = true;
    const wrapper = await openOn(7, [
      { id: 7, tags: [], format: "png" },
      { id: 5, tags: [], format: "png", stack_id: 40 },
    ]);
    const notices = useNoticeStore();
    const error = vi.spyOn(notices, "error");
    const thumb = document.body.appendChild(document.createElement("button"));
    await rightClickStrip(wrapper, { id: 5, index: 1, stack_id: 40 }, thumb);
    stripVerb("delete-unrated").click();
    await flush();
    expect(wrapper.emitted("delete-picture")).toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
    expect(stripMenu()).toBeNull();
    thumb.remove();
  });
});

describe("the filmstrip menu's Delete label under the RANDOM shuffle", () => {
  // The shuffle lists every stack member as a row of its own, and the grid's
  // delete takes exactly the selection under it: the label must count the
  // picks, not promise a shut stack's whole membership.

  const SHUFFLE = [
    { id: 7, tags: [], format: "png" },
    { id: 5, tags: [], format: "png", stack_id: 40, stack_count: 3 },
    { id: 6, tags: [], format: "png", stack_id: 40, stack_count: 3 },
  ];

  async function openShuffled(sort) {
    setActivePinia(createPinia());
    useSortStore().selectedSort = sort;
    const wrapper = mount(Lightbox, {
      props: {
        open: false,
        initialImageId: 7,
        allImages: SHUFFLE,
        backendUrl: "http://test",
      },
      global: { stubs: STUBS },
    });
    await wrapper.setProps({ open: true });
    await flush();
    await flush();
    return wrapper;
  }

  it("calls a stacked thumb one picture under the shuffle", async () => {
    const wrapper = await openShuffled("RANDOM");
    const thumb = document.body.appendChild(document.createElement("button"));
    await rightClickStrip(wrapper, { id: 5, index: 1, stack_id: 40 }, thumb);
    expect(stripMenu()).not.toBeNull();
    expect(stripVerb("delete").textContent).toContain("Delete");
    expect(stripVerb("delete").textContent).not.toContain("3 pictures");
    thumb.remove();
    wrapper.unmount();
  });

  it("still counts a shut stack's membership under other sorts", async () => {
    const wrapper = await openShuffled("DATE");
    const thumb = document.body.appendChild(document.createElement("button"));
    await rightClickStrip(wrapper, { id: 5, index: 1, stack_id: 40 }, thumb);
    expect(stripVerb("delete").textContent).toContain("Delete 3 pictures");
    thumb.remove();
    wrapper.unmount();
  });
});
