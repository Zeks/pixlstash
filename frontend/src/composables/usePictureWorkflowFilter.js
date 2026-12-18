// "All from this workflow" on the grid's right-click menu: the right-clicked
// picture's workflow becomes the grid's workflow filter, and nothing else
// moves. The view (set or character), the sort, the search and every other
// filter keep what they had, and the grid re-fetches with the workflow added.
//
// The point of the difference from `useWorkflowPictures`: that composable's
// link says "all", so its arrival CLEARS the view it lands in. This row says
// "this workflow, in what I am already looking at", so it only sets the
// workflow filter. The grid's own filter watcher (which names
// `workflowFilter`) does the refetch, exactly as the chip's × does - so this
// neither resets the view nor bumps `gridVersion` (a second, throttled fetch
// racing the one the watcher already fired).

import { getPictureWorkflow } from "../api/pictures";
import { useFilterStore } from "../stores/useFilterStore";
import { useNoticeStore } from "../stores/useNoticeStore";
import { errorDetail } from "../utils/apiError";

export function usePictureWorkflowFilter() {
  const filterStore = useFilterStore();
  const noticeStore = useNoticeStore();

  /**
   * Filter the grid to every picture *pictureId*'s workflow made.
   * @param {number|string} pictureId
   */
  async function allFromWorkflow(pictureId) {
    let card;
    try {
      card = await getPictureWorkflow(pictureId);
    } catch (e) {
      noticeStore.error(
        `Couldn't read the picture's workflow. ${errorDetail(e)}`,
        { key: "all-from-workflow" },
      );
      return;
    }
    if (!card?.workflow_id) {
      // A photo, an A1111 file, a graph not filed yet: there is nothing to
      // filter to, and the grid already shows what the filters show.
      noticeStore.info(
        "This picture has no workflow, so there is nothing to filter to.",
        { key: "all-from-workflow" },
      );
      return;
    }
    // Replaces whatever workflow filter was on: the row promises one
    // workflow's pictures, not the union of that with the old filter's.
    filterStore.workflowFilter = [{ id: card.workflow_id, name: card.name }];
  }

  return { allFromWorkflow };
}
