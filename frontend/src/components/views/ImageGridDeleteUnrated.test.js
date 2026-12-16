// `deleteSelected`'s scoping: the filmstrip's "Delete unrated" hands the
// grid the stack's unrated ids and expects exactly those to go - a shut
// stack's rated and favourited members stay. Without the flag, the grid's
// own rule stands: deleting one picture of a shut stack takes every member.
// Under the RANDOM shuffle that rule is lifted: the shuffle lists every
// stack member as a tile of its own, so a delete acts on the selection alone.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { ref } from "vue";
import { useSelectionStore } from "../../stores/useSelectionStore";
import { useSortStore } from "../../stores/useSortStore";

const apiGet = vi.fn();
const apiDelete = vi.fn();

vi.mock("../../utils/apiClient", async () => {
  const { ref, computed } = await import("vue");
  return {
    apiClient: {
      get: (...args) => apiGet(...args),
      post: vi.fn(async () => ({ data: {} })),
      patch: vi.fn(async () => ({ data: {} })),
      put: vi.fn(async () => ({ data: {} })),
      delete: (...args) => apiDelete(...args),
    },
    onSessionReset: () => () => {},
    activateShareToken: vi.fn(),
    appendShareToken: (url) => url,
    checkLoginStatus: vi.fn(),
    checkSession: vi.fn(),
    isAuthenticated: ref(true),
    isReadOnly: computed(() => false),
    login: vi.fn(),
    logout: vi.fn(),
    sessionContext: ref({ scope: "ALL" }),
    setRequestClientId: vi.fn(),
    newOperationBatchId: vi.fn(() => "cli-test-batch"),
    operationBatchHeaders: (batchId) => ({
      headers: { "X-Operation-Batch-Id": batchId },
    }),
    API_BASE_URL: "/api/v1",
  };
});
vi.mock("vuetify/components", async () => {
  const { vuetifyComponentStubs } = await import("../../testing/vuetifyStubs");
  return vuetifyComponentStubs();
});
vi.mock("vue-router", () => ({
  useRoute: () => ({ query: {}, params: {}, path: "/", name: "grid" }),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    currentRoute: ref({ query: {} }),
  }),
}));

import ImageGrid from "./ImageGrid.vue";

let wrapper;

// The ids the bulk delete sent, as `deletePictures` put them in the body.
const deletedIds = () =>
  apiDelete.mock.calls.map(([, config]) => config?.data?.picture_ids);

beforeEach(() => {
  setActivePinia(createPinia());
  useSelectionStore().selectedCharacter = "ALL";
  useSortStore().selectedSort = "DATE";
  apiGet.mockReset().mockImplementation((url) =>
    Promise.resolve({
      data: String(url).includes("/count") ? { count: 0 } : [],
    }),
  );
  apiDelete.mockReset().mockResolvedValue({ data: {} });
});

afterEach(() => {
  wrapper?.unmount();
  vi.restoreAllMocks();
});

// The grid as the filmstrip sees it: a shut stack of 1, 2 and 4 drawn as its
// leader's one tile, and one loose picture.
async function prepareGrid() {
  wrapper = mount(ImageGrid, {
    shallow: true,
    props: { backendUrl: "/api/v1" },
    global: {
      stubs: { "v-icon": true, "v-snackbar": true },
      config: {
        compilerOptions: { isCustomElement: (tag) => tag.startsWith("v-") },
      },
    },
  });
  await flushPromises();
  const pictures = [
    { id: 1, stack_id: 40, stack_position: 0, tags: [] },
    { id: 3, stack_id: null, tags: [] },
  ];
  wrapper.vm.allGridImages = pictures;
  wrapper.vm.$.setupState.lastFetchedGridImages = pictures;
  wrapper.vm.selectedImageIds = [];
  apiGet.mockClear();
}

describe("deleteSelected's exactIds", () => {
  it("deletes exactly the given ids from a shut stack", async () => {
    await prepareGrid();
    await wrapper.vm.$.setupState.deleteSelected([1], null, null, null, true);
    expect(deletedIds()).toEqual([[1]]);
    // The leader went, so the grid re-reads for the promoted one.
    await vi.waitFor(
      () =>
        expect(
          apiGet.mock.calls.some(([url]) =>
            String(url).includes("/pictures/stream"),
          ),
        ).toBe(true),
      { timeout: 2500 },
    );
  });

  it("still takes a shut stack's every member when not exact", async () => {
    await prepareGrid();
    apiGet.mockImplementation((url) =>
      Promise.resolve(
        String(url).endsWith("/stacks/40")
          ? { data: { picture_ids: [1, 2, 4] } }
          : { data: String(url).includes("/count") ? { count: 0 } : [] },
      ),
    );
    await wrapper.vm.$.setupState.deleteSelected([1], null, null, null, false);
    expect(deletedIds()).toEqual([[1, 2, 4]]);
  });
});

describe("deleteSelected under the RANDOM shuffle", () => {
  // The shuffle lists every stack member as a tile of its own, so a delete
  // here acts on the selection alone: a stacked picture's stack is never
  // taken whole behind its back.

  const stackWideningGet = (url) =>
    Promise.resolve(
      String(url).endsWith("/stacks/40")
        ? { data: { picture_ids: [1, 2, 4] } }
        : { data: String(url).includes("/count") ? { count: 0 } : [] },
    );

  it("deletes exactly the selected picture when it belongs to a shut stack", async () => {
    await prepareGrid();
    useSortStore().selectedSort = "RANDOM";
    apiGet.mockImplementation(stackWideningGet);
    await wrapper.vm.$.setupState.deleteSelected([1], null, null, null, false);
    expect(deletedIds()).toEqual([[1]]);
    // The stack was never read to widen the delete.
    expect(
      apiGet.mock.calls.some(([url]) => String(url).includes("/stacks/40")),
    ).toBe(false);
  });

  it("deletes exactly a selection of several stacked pictures", async () => {
    await prepareGrid();
    useSortStore().selectedSort = "RANDOM";
    // Two members of the shut stack and one loose picture, the first two
    // selected together.
    wrapper.vm.allGridImages = [
      { id: 1, stack_id: 40, stack_position: 0, tags: [] },
      { id: 2, stack_id: 40, stack_position: 1, tags: [] },
      { id: 3, stack_id: null, tags: [] },
    ];
    wrapper.vm.$.setupState.lastFetchedGridImages = wrapper.vm.allGridImages;
    await wrapper.vm.$.setupState.deleteSelected([1, 2], null, null, null, false);
    expect(deletedIds()).toEqual([[1, 2]]);
  });

  it("still widens a shut stack's delete under another sort", async () => {
    await prepareGrid();
    useSortStore().selectedSort = "DATE";
    apiGet.mockImplementation(stackWideningGet);
    await wrapper.vm.$.setupState.deleteSelected([1], null, null, null, false);
    expect(deletedIds()).toEqual([[1, 2, 4]]);
  });
});
