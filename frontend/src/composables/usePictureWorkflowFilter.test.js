// "All from this workflow" on the grid's right-click menu: the right-clicked
// picture's workflow becomes the grid's workflow filter, and nothing else moves.
//
// The contract under test is the difference from `useWorkflowPictures`: that
// link says "all", so its arrival clears the view. This row says "this workflow,
// in what I am already looking at", so it sets the workflow filter and leaves
// every other filter the grid had. The grid's own filter watcher does the
// refetch (ImageGridWorkflowFilter.test.js pins that on the wire), so this
// composable asserts only the state it owns.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { ref } from "vue";
import { setActivePinia, createPinia } from "pinia";

const getPictureWorkflow = vi.fn();

vi.mock("../api/pictures", () => ({
  getPictureWorkflow: (...a) => getPictureWorkflow(...a),
}));

vi.mock("../utils/apiClient", () => ({
  isReadOnly: ref(false),
  onSessionReset: () => () => {},
}));

import { useFilterStore } from "../stores/useFilterStore";
import { useNoticeStore } from "../stores/useNoticeStore";
import { usePictureWorkflowFilter } from "./usePictureWorkflowFilter";

beforeEach(() => {
  setActivePinia(createPinia());
  getPictureWorkflow.mockReset();
});

function setup() {
  const { allFromWorkflow } = usePictureWorkflowFilter();
  const filterStore = useFilterStore();
  const noticeStore = useNoticeStore();
  return { allFromWorkflow, filterStore, noticeStore };
}

describe("allFromWorkflow", () => {
  it("sets the workflow filter from the answer", async () => {
    getPictureWorkflow.mockResolvedValue({ workflow_id: "auto:abc", name: "Text to Image" });
    const { allFromWorkflow, filterStore } = setup();

    await allFromWorkflow(7);

    expect(getPictureWorkflow).toHaveBeenCalledWith(7);
    expect(filterStore.workflowFilter).toEqual([
      { id: "auto:abc", name: "Text to Image" },
    ]);
  });

  it("keeps every other filter the grid had - the point of the row", async () => {
    getPictureWorkflow.mockResolvedValue({ workflow_id: "auto:abc", name: "W" });
    const { allFromWorkflow, filterStore } = setup();
    // A tag filter and a favourite-only tick the user had on before the click.
    filterStore.tagFilter = ["cat"];
    filterStore.favouriteOnlyFilter = true;

    await allFromWorkflow(7);

    expect(filterStore.workflowFilter).toEqual([{ id: "auto:abc", name: "W" }]);
    expect(filterStore.tagFilter).toEqual(["cat"]);
    expect(filterStore.favouriteOnlyFilter).toBe(true);
  });

  it("replaces an old workflow filter rather than unioning it in", async () => {
    getPictureWorkflow.mockResolvedValue({ workflow_id: "auto:new", name: "New" });
    const { allFromWorkflow, filterStore } = setup();
    filterStore.workflowFilter = [{ id: "auto:old", name: "Old" }];

    await allFromWorkflow(7);

    expect(filterStore.workflowFilter).toEqual([{ id: "auto:new", name: "New" }]);
  });

  it("a picture with no workflow says so and leaves the filter alone", async () => {
    getPictureWorkflow.mockResolvedValue({ workflow_id: null, name: null });
    const { allFromWorkflow, filterStore, noticeStore } = setup();
    filterStore.workflowFilter = [{ id: "auto:keep", name: "Keep" }];

    await allFromWorkflow(7);

    expect(filterStore.workflowFilter).toEqual([{ id: "auto:keep", name: "Keep" }]);
    expect(noticeStore.notices.some((n) => /no workflow/i.test(n.text))).toBe(true);
  });

  it("a failed read is an error and leaves the filter alone", async () => {
    getPictureWorkflow.mockRejectedValue(new Error("boom"));
    const { allFromWorkflow, filterStore, noticeStore } = setup();

    await allFromWorkflow(7);

    expect(filterStore.workflowFilter).toEqual([]);
    expect(noticeStore.notices.some((n) => n.level === "error")).toBe(true);
  });
});
