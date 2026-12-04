import React, { useEffect, useState, useMemo, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useNavigate, useParams } from 'react-router-dom';
import { Row, Col, Modal, Button } from 'react-bootstrap';
import { RootState } from '../store/store';
import { placeWord, setCurrentSection, saveSolution, completeTutorial, checkSectionUnlocks, resetLevel } from '../store/gameSlice';
import { Word, Slot, Section, Hint, HintDictionary, GameProgress } from '../store/types';
import { GAME_PROGRESS_KEY, DEVELOPER_MODE } from '../constants/storage';
import TutorialOverlay from './TutorialOverlay';
import '../styles/GameBoard.css';

import WordTile from './WordTile';
import { logMatchFiveFirstPlace, logMatchFiveLevelSolved, logMatchFiveLevelStart, logMatchFiveRetry, logMatchFiveShare, logMatchFiveStart, setMatchFiveLevelVia } from '../utils/analytics';
import { firstMinuteArm } from '../utils/variant';
import '../styles/FirstMinute.css';
import { canWebShare, webShareText } from '../utils/webShare';
import { announcePause, announceResume } from '../utils/nextUp';
import { prefersReducedMotion } from '../utils/motion';
import { fitStyle, useWebFontsMeasured, widestWordEm } from '../utils/fitText';

// The word a drop carries, or null for anything that is not one of our tiles.
// Text dragged in from the page or another tab (a selected word such as
// "Fruit") arrives as plain text; JSON.parse threw on it, once per drop.
const readDroppedWord = (data: DataTransfer): Word | null => {
  for (const raw of [data.getData('word'), data.getData('text/plain')]) {
    if (!raw) continue;
    try {
      const value = JSON.parse(raw) as Partial<Word> | null;
      if (value && typeof value === 'object' && typeof value.id === 'string') return value as Word;
    } catch {
      // Not a tile; try the next type.
    }
  }
  return null;
};

interface SectionWithId extends Section {
  id: string;
}

interface SectionCompletion {
  isComplete: boolean;
}

interface LevelCompletion {
  isComplete: boolean;
  uniqueSolutions: Set<string>;
}

interface TutorialStep {
  targetSelector: string;
  message: string;
  position: 'bottom' | 'top' | 'left';
}

// match_five_first_minute `new` (utils/variant.ts): what the line on the board answers.
type Coach =
  | { kind: 'right' | 'wrong'; word: string; heading: string }
  | { kind: 'rows' }
  | null;

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const numberWord = (n: number) => NUMBER_WORDS[n] ?? String(n);
// How long a finished board stays on its own, all green, before the next-level card joins it.
const SOLVED_BEAT_MS = 850;

const GameBoard: React.FC = () => {
  const { levelId = '' } = useParams();
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const [showLevelCompleteModal, setShowLevelCompleteModal] = useState(false);
  const [showTutorial, setShowTutorial] = useState(false);
  const [showHintTutorial, setShowHintTutorial] = useState(false);
  const [tutorialStep, setTutorialStep] = useState(0);
  const [showSettings, setShowSettings] = useState(false);
  const [showLevelSelector, setShowLevelSelector] = useState(false);
  const completionStateRef = useRef<Record<string, boolean>>({});
  // Selected word for tap-to-place (touch-friendly alternative to drag-and-drop)
  const [selectedWordId, setSelectedWordId] = useState<string | null>(null);
  // match_five_first_minute: chosen once per browser at boot (index.tsx).
  const isNew = firstMinuteArm() === 'new';
  const [coach, setCoach] = useState<Coach>(null);
  const [donePanelOpen, setDonePanelOpen] = useState(false);
  const boardOpenedAt = useRef(Date.now());
  const rowsSeen = useRef<{ levelId: string; count: number }>({ levelId: '', count: 0 });
  const donePrimaryRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const focusTitleNext = useRef(false);
  
  // Get the current level and hints from Redux store
  const levelIndex = useMemo(() => parseInt(levelId.split('_')[1]) - 1, [levelId]);
  
  const level = useSelector((state: RootState) => state.game.levels[levelIndex]);
  const hints = useSelector((state: RootState) => state.game.hints);
  const tutorials = useSelector((state: RootState) => state.game.tutorials);
  const levelProgress = useSelector((state: RootState) => state.game.levelProgress);

  // Slot words and headings are sized to their columns once the fonts load.
  useWebFontsMeasured();

  // Track if level has been initialized
  const [isInitialized, setIsInitialized] = useState(false);

  // Get all unlocked sections
  const sections = useMemo(() => {
    if (!level) return [] as SectionWithId[];
    return level.sections.filter(section => section.isUnlocked) as SectionWithId[];
  }, [level]);

  // Get all slots from unlocked sections in order
  const allSlots = useMemo(() => sections.flatMap(section => section.slots), [sections]);

  // Get available words from all unlocked sections
  const availableWords = useMemo(() => {
    if (!level) return [];
    return level.sections
      .filter(section => section.isUnlocked)
      .flatMap(section => section.availableWords);
  }, [level]);

  // Tutorial steps for the first level
  const tutorialSteps: TutorialStep[] = [
    {
      targetSelector: '.available-words-section',
      message: 'These are your words. Tap one, then tap the heading it belongs under. Dragging works too.',
      position: 'bottom'
    },
    {
      targetSelector: '.slots-grid',
      message: 'A slot turns green when its word fits the heading above it and red when it does not.',
      position: 'bottom'
    }
  ];

  // Tutorial steps for when second section unlocks
  const sectionTutorialSteps: TutorialStep[] = [
    {
      targetSelector: '.available-words-section',
      message: 'Five more words, and five more headings below.',
      position: 'bottom'
    },
    {
      targetSelector: '.slots-grid',
      message: 'A new word may only fit a slot you already filled. Move words around until every slot is green.',
      position: 'bottom'
    }
  ];

  // Tutorial steps for incorrect word hint
  const hintTutorialSteps: TutorialStep[] = [
    {
      targetSelector: '.slots-grid',
      message: 'A red slot holds a word that does not fit its heading. Many words fit more than one heading, so try it somewhere else.',
      position: 'top'
    }
  ];

  // Load level state when entering level
  useEffect(() => {
    if (!levelId || !level) return;

    const hasExistingProgress = levelProgress[levelId] && Object.keys(levelProgress[levelId].sections).length > 0;

    // Only initialize if this level has never been loaded before
    if (!hasExistingProgress) {
        console.log(`[GameBoard] First time loading level ${levelId}, initializing from game data`);
        
        // Initialize first section
        const firstSection = level.sections[0];
        if (firstSection) {
            dispatch(setCurrentSection({
                levelId,
                sectionId: firstSection.id,
                isUnlocked: true,
                wordsToAdd: firstSection.availableWords.map(word => ({ ...word }))
            }));
        }
        
        console.log(`[GameBoard] Initialized first section for level ${levelId}`);
    } else {
        console.log(`[GameBoard] Level ${levelId} already exists in Redux state, no initialization needed`);
    }
  }, [levelId, level, dispatch]);

  // Check for section unlocks only when words are placed
  const checkForUnlocks = () => {
    if (!levelId || !level) return;
    dispatch(checkSectionUnlocks({ levelId }));
  };

  // Load and check tutorial state
  useEffect(() => {
    if (isNew) return;
    if (levelId.includes('level_1')) {
      if (!tutorials.mainTutorialCompleted) {
        setShowTutorial(true);
      } else if (sections.length === 2 && !tutorials.sectionTutorialCompleted) {
        setTutorialStep(0);
        setShowTutorial(true);
      }
    }
  }, [isNew, levelId, sections.length, tutorials]);

  // Check for all slots filled but with incorrect words
  useEffect(() => {
    if (!level || !levelId || tutorials.hintTutorialCompleted) return;

    const allSlotsFilled = allSlots.every(slot => slot.currentWord);
    const hasIncorrectWord = allSlots.some(slot => {
      const hint = hints[slot.hintId];
      return slot.currentWord && hint && !hint.accepts.includes(slot.currentWord.text);
    });

    if (allSlotsFilled && hasIncorrectWord) {
      // The new arm says it on the board's line instead (coachMessage below).
      if (isNew) dispatch(completeTutorial({ type: 'hint' }));
      else setShowHintTutorial(true);
    }
  }, [isNew, dispatch, allSlots, level, levelId, tutorials.hintTutorialCompleted]);

  const handleTutorialComplete = () => {
    if (sections.length === 1) {
      dispatch(completeTutorial({ type: 'main' }));
    } else {
      dispatch(completeTutorial({ type: 'section' }));
    }
    setShowTutorial(false);
  };

  const handleTutorialNext = () => {
    setTutorialStep(prev => prev + 1);
  };

  const handleHintTutorialComplete = () => {
    dispatch(completeTutorial({ type: 'hint' }));
    setShowHintTutorial(false);
  };

  const nextLevel = useSelector((state: RootState) => {
    const levels = state.game.levels;
    const currentLevelNum = parseInt(levelId.split('_')[1]);
    return currentLevelNum < levels.length ? levels[currentLevelNum] : undefined;
  });

  const totalLevels = useSelector((state: RootState) => state.game.levels.length);

  // Share result: 'idle' until a copy attempt, then feedback text under the buttons.
  const [shareStatus, setShareStatus] = useState<'idle' | 'copied' | 'copy_failed'>('idle');

  useEffect(() => {
    setShareStatus('idle');
  }, [levelId]);

  // The all-levels-complete variant fires when there is no next level — the
  // same condition that makes logMatchFiveLevelSolved fire game_complete.
  const shareText = nextLevel
    ? `Match Five: level ${parseInt(levelId.split('_')[1])} of ${totalLevels} cleared\nPlay free: https://burgerfun.ca/match-five/`
    : `Match Five: all ${totalLevels} levels cleared\nPlay free: https://burgerfun.ca/match-five/`;

  const handleCopyShare = async () => {
    try {
      await navigator.clipboard.writeText(shareText);
      setShareStatus('copied');
      // Only a successful copy counts as a share.
      logMatchFiveShare('copy');
    } catch {
      setShareStatus('copy_failed');
    }
  };

  // Native share sheet where the platform has one; the copy button stays for
  // everyone. A dismissed sheet is not a share — only 'shared' logs, and
  // 'failed' falls back to the clipboard path.
  const handleNativeShare = async () => {
    const outcome = await webShareText(shareText);
    if (outcome === 'shared') {
      logMatchFiveShare('web_share');
    } else if (outcome === 'failed') {
      await handleCopyShare();
    }
  };

  // Leaving the board any other way (the browser's Back) ends a pause too.
  useEffect(() => () => announceResume(), []);

  // Watch for level completion
  useEffect(() => {
    if (!levelId || !level) return;
    
    // Check if all sections are unlocked and have correct words
    const allSectionsUnlocked = level.sections.every(section => section.isUnlocked);
    const allSectionsCorrect = level.sections.every(section =>
      section.slots.every(slot => {
        const hint = hints[slot.hintId];
        return slot.currentWord && hint && hint.accepts.includes(slot.currentWord.text);
      })
    );

    const wasComplete = completionStateRef.current[levelId];
    completionStateRef.current[levelId] = Boolean(allSectionsUnlocked && allSectionsCorrect);

    // Only count a solve on the incomplete -> complete transition. Loading a
    // previously completed level must not manufacture another conversion.
    if (allSectionsUnlocked && allSectionsCorrect) {
      setShowLevelCompleteModal(true);
      // The completion modal is a pause point every time it opens, including on
      // a level that was already solved when it loaded (Next Level through saved levels).
      if (wasComplete !== true) announcePause(nextLevel ? 'level-complete' : 'game-complete');
      if (wasComplete === false) {
        const levelNumber = parseInt(levelId.split('_')[1]);
        logMatchFiveLevelSolved(levelNumber, !nextLevel);
        setShareStatus('idle');
      }
    } else {
      setShowLevelCompleteModal(false);
    }
  }, [levelId, level, hints, nextLevel, setShowLevelCompleteModal]);

  const levelNumber = parseInt(levelId.split('_')[1]);

  // level_start in both arms: once per level per page load (utils/analytics.ts).
  const hasLevel = Boolean(level);
  useEffect(() => {
    if (!hasLevel) return;
    logMatchFiveLevelStart(levelNumber);
    boardOpenedAt.current = Date.now();
    setCoach(null);
    setSelectedWordId(null);
    if (focusTitleNext.current) {
      focusTitleNext.current = false;
      titleRef.current?.focus({ preventScroll: true });
    }
  }, [levelId, levelNumber, hasLevel]);

  // New arm: a row opening is the board's news. Level 1's first row right also ends the
  // first tutorial (the same flag the control's modal sets, so saves read the same).
  useEffect(() => {
    if (!isNew) return;
    const seen = rowsSeen.current;
    if (seen.levelId !== levelId) {
      rowsSeen.current = { levelId, count: sections.length };
      return;
    }
    if (sections.length > seen.count) {
      setCoach({ kind: 'rows' });
      if (!tutorials.mainTutorialCompleted) dispatch(completeTutorial({ type: 'main' }));
    }
    rowsSeen.current = { levelId, count: sections.length };
  }, [isNew, dispatch, levelId, sections.length, tutorials.mainTutorialCompleted]);

  // New arm: the finished board is shown on its own for a beat, then the next-level card.
  useEffect(() => {
    if (!isNew) return;
    if (!showLevelCompleteModal) {
      setDonePanelOpen(false);
      return;
    }
    if (!tutorials.sectionTutorialCompleted && levelNumber === 1) {
      dispatch(completeTutorial({ type: 'main' }));
      dispatch(completeTutorial({ type: 'section' }));
    }
    const timer = window.setTimeout(() => setDonePanelOpen(true), prefersReducedMotion() ? 0 : SOLVED_BEAT_MS);
    return () => window.clearTimeout(timer);
  }, [isNew, dispatch, showLevelCompleteModal, levelNumber, tutorials.sectionTutorialCompleted]);

  useEffect(() => {
    if (donePanelOpen) donePrimaryRef.current?.focus({ preventScroll: true });
  }, [donePanelOpen]);

  // Both arms: the first placement of the page (first_place); the new arm's line says what happened.
  const notePlaced = (word: Word, slotId: string) => {
    const slot = allSlots.find(s => s.id === slotId);
    if (!slot) return;
    const fits = isWordAccepted(word, slot);
    logMatchFiveFirstPlace(levelNumber, fits, Date.now() - boardOpenedAt.current);
    if (isNew) setCoach({ kind: fits ? 'right' : 'wrong', word: word.text, heading: getHintText(slot.hintId) });
  };

  // Modify the next level button handler
  const handleNextLevel = () => {
    const nextLevelNum = parseInt(levelId.split('_')[1]) + 1;
    const nextLevelId = `level_${nextLevelNum}`;
    
    console.log(`[GameBoard] Navigating to next level ${nextLevelId}`);
    
    // If the level doesn't exist in progress yet, initialize it
    if (!levelProgress[nextLevelId]) {
      const firstSection = level.sections[0];
      if (firstSection) {
        dispatch(setCurrentSection({
          levelId: nextLevelId,
          sectionId: `section_${nextLevelNum}_1`,
          isUnlocked: true,
          wordsToAdd: firstSection.availableWords.map(word => ({ ...word }))
        }));
      }
    }
    
    setShowLevelCompleteModal(false);
    announceResume();
    setMatchFiveLevelVia('next');
    focusTitleNext.current = true;
    navigate(`/play/${nextLevelId}`);
  };

  const handleDragStart = (e: React.DragEvent<HTMLDivElement>, word: Word) => {
    if (!levelId || !level || sections.length === 0) {
      return;
    }

    logMatchFiveStart('level', levelId);

    const wordData = JSON.stringify(word);
    e.dataTransfer.setData('text/plain', wordData);
    e.dataTransfer.setData('word', wordData);
    e.dataTransfer.setData('sourceLevelId', levelId);
    
    // Find the section and slot that contains this word
    let sourceSection;
    let sourceSlot;
    for (const section of sections) {
      sourceSlot = section.slots.find(slot => slot.currentWord?.id === word.id);
      if (sourceSlot) {
        sourceSection = section;
        break;
      }
    }

    // Only set sourceSectionId if the word was found in a slot
    if (sourceSection && sourceSlot) {
      e.dataTransfer.setData('sourceSectionId', sourceSection.id);
      e.dataTransfer.setData('sourceSlotId', sourceSlot.id);
    }
  };

  const handleDragEnd = () => {
    cleanupDragStates();
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>, slotId: string) => {
    if (!levelId || !level) return;

    e.preventDefault();
    e.currentTarget.classList.remove('drag-over');
    
    const word = readDroppedWord(e.dataTransfer);
    if (!word) return;
    const sourceLevelId = e.dataTransfer.getData('sourceLevelId');
    const sourceSectionId = e.dataTransfer.getData('sourceSectionId');
    const sourceSlotId = e.dataTransfer.getData('sourceSlotId');
    
    // Find the section that owns this slot
    const targetSection = sections.find(section => 
      section.slots.some(slot => slot.id === slotId)
    );
    if (!targetSection) return;

    const levelNum = parseInt(levelId.split('_')[1]);
    const sectionIndex = sections.indexOf(targetSection);
    const targetSectionId = `section_${levelNum}_${sectionIndex + 1}`;

    // If the slot already has a word and the source was another slot, switch the words
    const existingWord = targetSection.slots.find(slot => slot.id === slotId)?.currentWord;

    if (existingWord && sourceSlotId) {
      dispatch(placeWord({ 
        levelId, 
        sectionId: sourceSectionId,
        slotId: sourceSlotId, 
        word: existingWord,
        sourceLevelId: levelId,
        sourceSectionId: targetSectionId
      }));
    } else if (existingWord) {
      dispatch(placeWord({ 
        levelId, 
        sectionId: targetSectionId,
        slotId: 'inventory', 
        word: existingWord,
        sourceLevelId: levelId,
        sourceSectionId: targetSectionId
      }));
    }
    
    dispatch(placeWord({ 
      levelId, 
      sectionId: targetSectionId,
      slotId, 
      word,
      sourceLevelId,
      sourceSectionId
    }));
    notePlaced(word, slotId);

    // Check section unlocks after word placement
    checkForUnlocks();
  };

  // Add cleanup function for drag states
  const cleanupDragStates = () => {
    document.querySelectorAll('.drag-over').forEach(element => {
      element.classList.remove('drag-over');
    });
  };

  const handleInventoryDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!levelId || !level || sections.length === 0) {
      return;
    }

    e.preventDefault();
    e.currentTarget.classList.remove('drag-over');

    const word = readDroppedWord(e.dataTransfer);
    if (!word) return;
    const sourceLevelId = e.dataTransfer.getData('sourceLevelId');
    const sourceSectionId = e.dataTransfer.getData('sourceSectionId');

    // Prevent inventory to inventory drops
    const isFromInventory = !sourceSectionId;
    if (isFromInventory) {
      return;
    }

    dispatch(placeWord({ 
      levelId, 
      sectionId: sections[0].id,
      slotId: 'inventory', 
      word,
      sourceLevelId,
      sourceSectionId
    }));
  };

  // Add this function to handle drag over for inventory
  const handleInventoryDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    const sourceSectionId = e.dataTransfer.getData('sourceSectionId');
    // Only allow drag over if the word is not from inventory
    if (!sourceSectionId) {
      return;
    }
    
    e.preventDefault();
    const section = e.currentTarget;
    if (!section.classList.contains('drag-over')) {
      section.classList.add('drag-over');
    }
  };

  // Tap-to-place: tapping a word that is already placed in a slot returns it
  // to the inventory (matches previous click behavior, kept for desktop/mouse).
  const handleWordClick = (word: Word, fromSlot: boolean = false) => {
    if (!levelId || !level) return;

    // If this word is currently selected, tapping it again just deselects it
    // instead of also returning it to inventory.
    if (selectedWordId === word.id) {
      setSelectedWordId(null);
      return;
    }

    if (fromSlot) {
      const sourceSection = sections.find(section =>
        section.slots.some(slot => slot.currentWord?.id === word.id)
      );
      if (!sourceSection) return;

      dispatch(placeWord({
        levelId,
        sectionId: sourceSection.id,
        slotId: 'inventory',
        word,
        sourceLevelId: levelId,
        sourceSectionId: sourceSection.id
      }));
    } else {
      // For words from inventory, use the first unlocked section as target
      const firstSection = sections[0];
      if (!firstSection) return;

      dispatch(placeWord({
        levelId,
        sectionId: firstSection.id,
        slotId: 'inventory',
        word,
        sourceLevelId: levelId,
        sourceSectionId: firstSection.id
      }));
    }

    // Check section unlocks after word placement
    checkForUnlocks();
  };

  // Tap-to-place (touch-friendly alternative to native drag-and-drop):
  // - Tap an unselected word (from inventory/available words or a slot) to select it.
  // - Tap the selected word again to deselect it (handled in handleWordClick above).
  // - Tap a placed word that ISN'T selected to send it back to inventory (handleWordClick).
  // - Tap a hint slot while a word is selected to place that word into that slot.
  const handleWordTap = (word: Word) => {
    logMatchFiveStart('level', levelId);
    if (selectedWordId === word.id) {
      setSelectedWordId(null);
      return;
    }
    setSelectedWordId(word.id);
  };

  const findWordLocation = (word: Word): { sourceSectionId: string; sourceSlotId?: string } | null => {
    // Word currently sitting in a slot?
    for (const section of sections) {
      const slot = section.slots.find(s => s.currentWord?.id === word.id);
      if (slot) {
        return { sourceSectionId: section.id, sourceSlotId: slot.id };
      }
    }
    // Word currently in inventory or available words of some section
    for (const section of sections) {
      if (section.availableWords.some(w => w.id === word.id)) {
        return { sourceSectionId: section.id };
      }
    }
    if (level.inventory.some(w => w.id === word.id)) {
      return { sourceSectionId: '' };
    }
    return null;
  };

  const handleSlotTap = (slotId: string) => {
    if (!levelId || !level || !selectedWordId) return;

    // Find the selected word's full data (from a slot, available words, or inventory)
    let selectedWord: Word | undefined;
    for (const section of sections) {
      selectedWord = section.slots.find(s => s.currentWord?.id === selectedWordId)?.currentWord ?? undefined;
      if (selectedWord) break;
    }
    if (!selectedWord) {
      for (const section of sections) {
        selectedWord = section.availableWords.find(w => w.id === selectedWordId);
        if (selectedWord) break;
      }
    }
    if (!selectedWord) {
      selectedWord = level.inventory.find(w => w.id === selectedWordId);
    }
    if (!selectedWord) {
      setSelectedWordId(null);
      return;
    }

    const location = findWordLocation(selectedWord);

    // Find the section that owns the target slot
    const targetSection = sections.find(section =>
      section.slots.some(slot => slot.id === slotId)
    );
    if (!targetSection) return;

    const levelNum = parseInt(levelId.split('_')[1]);
    const sectionIndex = sections.indexOf(targetSection);
    const targetSectionId = `section_${levelNum}_${sectionIndex + 1}`;

    // If the target slot already has a word, move it out first (swap/return to inventory),
    // mirroring the native drag-and-drop behavior in handleDrop.
    const existingWord = targetSection.slots.find(slot => slot.id === slotId)?.currentWord;

    if (existingWord && existingWord.id !== selectedWord.id) {
      if (location?.sourceSlotId) {
        dispatch(placeWord({
          levelId,
          sectionId: location.sourceSectionId,
          slotId: location.sourceSlotId,
          word: existingWord,
          sourceLevelId: levelId,
          sourceSectionId: targetSectionId
        }));
      } else {
        dispatch(placeWord({
          levelId,
          sectionId: targetSectionId,
          slotId: 'inventory',
          word: existingWord,
          sourceLevelId: levelId,
          sourceSectionId: targetSectionId
        }));
      }
    }

    dispatch(placeWord({
      levelId,
      sectionId: targetSectionId,
      slotId,
      word: selectedWord,
      sourceLevelId: levelId,
      sourceSectionId: location?.sourceSectionId ?? ''
    }));

    setSelectedWordId(null);
    notePlaced(selectedWord, slotId);
    checkForUnlocks();
  };

  const isWordAccepted = (word: Word, slot: Slot) => {
    const hint = hints[slot.hintId];
    return hint ? hint.accepts.includes(word.text) : false;
  };

  const getHintText = (hintId: string): string => {
    // The hintId is the same as the display text in our case
    return hintId;
  };

  const handleReturnAllToInventory = () => {
    if (!levelId || !level || sections.length === 0) return;
    
    // First, collect all words from slots
    const wordsToMove = sections.flatMap(section => 
      section.slots
        .filter(slot => slot.currentWord !== null)
        .map(slot => ({
          word: slot.currentWord!,
          sectionId: section.id,
          slotId: slot.id
        }))
    );

    // Then move each word to inventory one by one
    wordsToMove.forEach(({ word, sectionId }) => {
      dispatch(placeWord({ 
        levelId, 
        sectionId: sections[0].id,
        slotId: 'inventory', 
        word,
        sourceLevelId: levelId,
        sourceSectionId: sectionId
      }));
    });
  };

  if (!level || sections.length === 0) return null;

  // match_five_first_minute `new`: the line on the board, the rows still to come, the finished-level card.
  const placedRight = (slot: Slot) => Boolean(slot.currentWord && isWordAccepted(slot.currentWord, slot));
  const toGo = allSlots.filter(slot => !placedRight(slot)).length;
  const boardFull = allSlots.every(slot => slot.currentWord);
  const placedWords = allSlots.map(slot => slot.currentWord).filter((word): word is Word => Boolean(word));
  const selectedText = selectedWordId
    ? [...availableWords, ...level.inventory, ...placedWords].find(word => word.id === selectedWordId)?.text
    : undefined;
  const wrongStillThere = coach?.kind === 'wrong' && allSlots.some(slot =>
    slot.currentWord?.text === coach.word && getHintText(slot.hintId) === coach.heading);
  let coachMessage = 'Pick a word, then pick the heading it goes under.';
  if (showLevelCompleteModal) coachMessage = '';
  else if (selectedText) coachMessage = `Now pick the heading ${selectedText} goes under.`;
  else if (coach?.kind === 'wrong' && wrongStillThere) coachMessage = `${coach.word} doesn't go under ${coach.heading}. Pick it again to take it back.`;
  else if (boardFull && toGo > 0) coachMessage = "Every heading has a word, but the red ones don't fit.";
  else if (coach?.kind === 'rows') coachMessage = 'Five new words, five new headings. A new word may need a spot you already filled.';
  else if (coach?.kind === 'right') coachMessage = `${coach.word} goes under ${coach.heading}. ${numberWord(toGo).charAt(0).toUpperCase()}${numberWord(toGo).slice(1)} to go.`;
  // Seen on level 1 until it is finished; after that the line is for screen readers only.
  const coachVisible = levelNumber === 1 && !tutorials.sectionTutorialCompleted;
  const lockedRows = level.sections.filter(section => !section.isUnlocked).length;
  const nextRows = nextLevel ? nextLevel.sections.length : 0;

  // After a keyboard placement or take-back the pressed element is gone; carry on from the tray.
  const refocusTray = () => {
    window.requestAnimationFrame(() => {
      const next = document.querySelector<HTMLElement>('.available-words-container .mf-tile');
      (next ?? titleRef.current)?.focus({ preventScroll: true });
    });
  };

  const handlePlayAgain = () => {
    logMatchFiveRetry(levelNumber);
    dispatch(resetLevel({ levelId }));
    setShowLevelCompleteModal(false);
    announceResume();
  };

  const handleLevelSelect = () => {
    announceResume();
    navigate('/levels');
  };

  const donePanel = (
    <section className="mf-done" aria-labelledby="mf-done-title">
      <h2 id="mf-done-title" className="mf-done-title">
        {nextLevel ? `Level ${levelNumber} done` : `All ${totalLevels} levels done`}
      </h2>
      <p className="mf-done-next">
        {nextLevel ? `Level ${levelNumber + 1} has ${numberWord(nextRows)} ${nextRows === 1 ? 'row' : 'rows'} of headings.` : "That's every level."}
      </p>
      <div className="mf-done-actions">
        {nextLevel && (
          <button type="button" className="mf-btn mf-btn-primary" ref={donePrimaryRef} onClick={handleNextLevel}>
            Play level {levelNumber + 1}
          </button>
        )}
        <button type="button" className="mf-btn" ref={nextLevel ? undefined : donePrimaryRef} onClick={handlePlayAgain}>
          Play again
        </button>
        <button type="button" className="mf-btn" onClick={handleLevelSelect}>
          Level select
        </button>
      </div>
      <div className="mf-done-share">
        {canWebShare() && (
          <button type="button" className="mf-link-btn" onClick={handleNativeShare}>Share</button>
        )}
        <button type="button" className="mf-link-btn" onClick={handleCopyShare}>Copy result</button>
        {shareStatus !== 'idle' && (
          <span className="level-complete-share-status" role="status">
            {shareStatus === 'copied' ? 'Copied to clipboard.' : 'Copy failed. Select the text above and copy it.'}
          </span>
        )}
      </div>
      {shareStatus === 'copy_failed' && <pre className="level-complete-share-text">{shareText}</pre>}
      <div className="level-complete-next">
        <burger-next-cards kind={nextLevel ? 'level-complete' : 'game-complete'} game="match-five" />
      </div>
    </section>
  );

  return (
    <div className={`game-board-container${isNew ? ' mf-fm' : ''}`}>
      {showTutorial && (
        <TutorialOverlay
          isVisible={showTutorial}
          currentStep={tutorialStep}
          steps={sections.length === 1 ? tutorialSteps : sectionTutorialSteps}
          onComplete={handleTutorialComplete}
          onNext={handleTutorialNext}
        />
      )}
      
      {showHintTutorial && (
        <TutorialOverlay
          isVisible={showHintTutorial}
          currentStep={0}
          steps={hintTutorialSteps}
          onComplete={handleHintTutorialComplete}
          onNext={handleHintTutorialComplete}
        />
      )}
      <div className="game-board">
        <Row className="game-board-row">
          <Col md={12} className="game-content">
            <div
              key={isNew ? levelId : undefined}
              className={`level-content${isNew ? ' mf-enter' : ''}${isNew && showLevelCompleteModal ? ' mf-solved' : ''}`}
            >
              {isNew ? (
                <h1 className="level-title" ref={titleRef} tabIndex={-1}>Level {levelNumber}</h1>
              ) : (
                <h1 className="level-title">Level {levelId.split('_')[1]}</h1>
              )}

              {isNew && donePanelOpen ? donePanel : (
              /* Combined available words and inventory section */
              <div className={`available-words-section${isNew && coachVisible && !selectedWordId && placedWords.length === 0 ? ' mf-cue' : ''}`}
                onDragOver={handleInventoryDragOver}
                onDragLeave={(e) => {
                  const section = e.currentTarget;
                  const rect = section.getBoundingClientRect();
                  if (
                    e.clientX <= rect.left ||
                    e.clientX >= rect.right ||
                    e.clientY <= rect.top ||
                    e.clientY >= rect.bottom
                  ) {
                    section.classList.remove('drag-over');
                  }
                }}
                onDrop={handleInventoryDrop}
              >
                <div className="available-words-header">
                  <h6 className="available-words-title">Available Words</h6>
                  {allSlots.some(slot => slot.currentWord) && (
                    <Button 
                      variant="outline-secondary"
                      size="sm"
                      onClick={handleReturnAllToInventory}
                    >
                      Return all words
                    </Button>
                  )}
                </div>
                <div className="available-words-container">
                  {availableWords.map((word: Word) => (
                    <WordTile
                      key={word.id}
                      word={word.text}
                      selected={selectedWordId === word.id}
                      keyboard={isNew}
                      onDragStart={(e) => handleDragStart(e, word)}
                      onClick={() => handleWordTap(word)}
                    />
                  ))}
                  {level.inventory.map((word) => (
                    <WordTile
                      key={word.id}
                      word={word.text}
                      selected={selectedWordId === word.id}
                      keyboard={isNew}
                      onDragStart={(e) => handleDragStart(e, word)}
                      onClick={() => handleWordTap(word)}
                    />
                  ))}
                </div>
              </div>
              )}

              {isNew && (
                <p
                  className={`mf-coach${coachVisible && coachMessage ? '' : ' mf-sr-only'}`}
                  role="status"
                  aria-live="polite"
                >
                  {coachMessage}
                </p>
              )}

              {/* Slots grid */}
              <div className="slots-grid">
                {allSlots.map((slot, slotIndex) => {
                  const heading = getHintText(slot.hintId);
                  const fits = Boolean(slot.currentWord && isWordAccepted(slot.currentWord, slot));
                  return (
                  <div
                    key={slot.id}
                    className={`slot-card ${slot.currentWord && isWordAccepted(slot.currentWord, slot) ? 'correct' : ''}
                               ${slot.currentWord && !isWordAccepted(slot.currentWord, slot) ? 'incorrect' : ''}
                               ${selectedWordId && slot.currentWord?.id !== selectedWordId ? 'slot-tappable' : ''}`}
                    style={isNew ? ({ '--i': slotIndex } as React.CSSProperties) : undefined}
                    role={isNew ? 'group' : undefined}
                    aria-label={isNew ? heading : undefined}
                    onDragOver={(e) => {
                      e.preventDefault();
                      const card = e.currentTarget;
                      if (!card.classList.contains('drag-over')) {
                        card.classList.add('drag-over');
                      }
                    }}
                    onDragLeave={(e) => {
                      const card = e.currentTarget;
                      const rect = card.getBoundingClientRect();
                      if (
                        e.clientX <= rect.left ||
                        e.clientX >= rect.right ||
                        e.clientY <= rect.top ||
                        e.clientY >= rect.bottom
                      ) {
                        card.classList.remove('drag-over');
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      cleanupDragStates();
                      handleDrop(e, slot.id);
                    }}
                    onClick={() => {
                      // Only handle slot-level taps when a word is selected and the tap
                      // target is the slot card itself (not the word tile, which has its
                      // own onClick to select/deselect/return-to-inventory).
                      if (selectedWordId) {
                        handleSlotTap(slot.id);
                      }
                    }}
                  >
                    <div className="hint-word" style={fitStyle(widestWordEm(heading, 'heading'))} aria-hidden={isNew ? true : undefined}>{heading}</div>
                    <div className="word-container">
                      {slot.currentWord ? (
                        <WordTile
                          key={isNew ? slot.currentWord.id : undefined}
                          word={slot.currentWord.text}
                          fit
                          selected={selectedWordId === slot.currentWord.id}
                          keyboard={isNew}
                          label={isNew ? `${slot.currentWord.text}, under ${heading}, ${fits ? 'fits' : "doesn't fit"}` : undefined}
                          onDragStart={(e) => handleDragStart(e, slot.currentWord!)}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleWordClick(slot.currentWord!, true);
                            if (e.type === 'keydown') refocusTray();
                          }}
                        />
                      ) : isNew ? (
                        <div
                          className="empty-slot-well"
                          role="button"
                          tabIndex={selectedWordId ? 0 : -1}
                          aria-label={selectedText ? `Put ${selectedText} under ${heading}` : `${heading}, empty`}
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter' && e.key !== ' ') return;
                            e.preventDefault();
                            if (!selectedWordId) return;
                            handleSlotTap(slot.id);
                            refocusTray();
                          }}
                        />
                      ) : (
                        <div className="empty-slot-well" aria-hidden="true" />
                      )}
                    </div>
                  </div>
                  );
                })}
              </div>

              {isNew && lockedRows > 0 && (
                <div className="mf-ghost-rows" aria-hidden="true">
                  {Array.from({ length: lockedRows }, (_, row) => (
                    <div key={row} className="mf-ghost-row">
                      {row === 0 && <span>Opens when every word above fits.</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Col>
        </Row>

        {!isNew && (
          <Modal show={showLevelCompleteModal} onHide={() => setShowLevelCompleteModal(false)} centered backdrop="static" keyboard={false} animation={!prefersReducedMotion()}>
            <Modal.Header>
              <Modal.Title>
                {nextLevel ? 'Level Complete!' : 'Congratulations!'}
              </Modal.Title>
            </Modal.Header>
            <Modal.Body>
              <div className="level-complete-message">
                {nextLevel ? (
                  'You\'ve completed this level!'
                ) : (
                  'You\'ve completed all available levels!'
                )}
              </div>
              <div className="level-complete-submessage">
                {!nextLevel && 'More levels coming soon! Stay tuned for new challenges.'}
              </div>
              <div className="level-complete-share">
                <pre className="level-complete-share-text">{shareText}</pre>
                <div className="level-complete-share-buttons">
                  {canWebShare() && (
                    <Button variant="outline-primary" size="sm" onClick={handleNativeShare}>
                      Share
                    </Button>
                  )}
                  <Button variant="outline-primary" size="sm" onClick={handleCopyShare}>
                    Copy result
                  </Button>
                </div>
                {shareStatus !== 'idle' && (
                  <div className="level-complete-share-status" role="status">
                    {shareStatus === 'copied' ? 'Copied to clipboard.' : 'Copy failed. Select the text above and copy it.'}
                  </div>
                )}
              </div>
            </Modal.Body>
            <Modal.Footer>
              <Button 
                variant="secondary" 
                onClick={() => {
                  logMatchFiveRetry(parseInt(levelId.split('_')[1]));
                  dispatch(resetLevel({ levelId }));
                  setShowLevelCompleteModal(false);
                  announceResume();
                }}
              >
                Play Again
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  announceResume();
                  navigate('/levels');
                }}
              >
                Level Select
              </Button>
              {nextLevel && (
                <Button 
                  variant="primary" 
                  onClick={handleNextLevel}
                >
                  Next Level
                </Button>
              )}
            </Modal.Footer>
            {/* burgerfun.ca's "Next up" row, after every control above. Empty and
                zero-size until the site's runtime fills it; inert elsewhere. */}
            <div className="level-complete-next">
              <burger-next-cards kind={nextLevel ? 'level-complete' : 'game-complete'} game="match-five" />
            </div>
          </Modal>
        )}
      </div>
    </div>
  );
};

export default GameBoard;
