import { ref } from "vue";
import { defineStore } from "pinia";

export const useSortStore = defineStore("sort", () => {
  const selectedSort = ref("");
  const selectedDescending = ref(true);
  const sortOptions = ref([]);
  const stackThreshold = ref(null);
  const selectedSimilarityCharacter = ref(null);
  const similarityCharacterOptions = ref([]);
  // RANDOM sort (the View menu's "Sort: Random" switch): the shuffle key sent
  // with every grid fetch while random is on, so the offset-paginated stream
  // stays one consistent shuffle. Rolled fresh on each toggle-on, dropped on
  // toggle-off. The two previous-* refs remember what random is standing in
  // for, so toggling off restores the pre-random view. In-memory only: a
  // restart restores sort=RANDOM from config with a freshly rolled seed.
  const randomSeed = ref(null);
  const randomPreviousSort = ref(null);
  const randomPreviousDescending = ref(true);

  function setSortOptions(options) {
    sortOptions.value = Array.isArray(options) ? options : [];
  }

  function setSimilarityCharacterOptions(options) {
    similarityCharacterOptions.value = Array.isArray(options) ? options : [];
  }

  return {
    setSortOptions,
    setSimilarityCharacterOptions,
    selectedSort,
    selectedDescending,
    sortOptions,
    stackThreshold,
    selectedSimilarityCharacter,
    similarityCharacterOptions,
    randomSeed,
    randomPreviousSort,
    randomPreviousDescending,
  };
});
