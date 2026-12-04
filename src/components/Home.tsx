import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { RootState } from '../store/store';
import FallingWords from './FallingWords';
import WordTile from './WordTile';
import { logMatchFiveCrossClick, logMatchFiveStart, setMatchFiveLevelVia } from '../utils/analytics';
import { firstMinuteArm } from '../utils/variant';
import '../styles/Home.css';

interface LevelCompletion {
  isComplete: boolean;
}

const Home: React.FC = () => {
  const navigate = useNavigate();
  const levels = useSelector((state: RootState) => state.game.levels);
  const levelProgress = useSelector((state: RootState) => state.game.levelProgress);

  // match_five_first_minute `new`: the first level without a solution, read from the save (the
  // same test Level Select uses). The control's findLastUnlockedLevel reads level_completion_*
  // keys that nothing writes any more, so it always opens level 1.
  const firstUnfinishedLevel = () => {
    for (let i = 0; i < levels.length; i++) {
      const levelId = `level_${i + 1}`;
      if ((levelProgress[levelId]?.solutions?.length ?? 0) === 0) return levelId;
    }
    return `level_${Math.max(1, levels.length)}`;
  };

  const findLastUnlockedLevel = () => {
    // Go through levels in reverse to find the last unlocked one
    for (let i = levels.length - 1; i >= 0; i--) {
      const levelId = `level_${i + 1}`;
      // A level is accessible if it's the first level or if the previous level is complete
      if (i === 0 || isLevelComplete(`level_${i}`)) {
        return levelId;
      }
    }
    // If no level is found (shouldn't happen), return the first level
    return 'level_1';
  };

  const isLevelComplete = (levelId: string): boolean => {
    const saved = localStorage.getItem(`level_completion_${levelId}`);
    if (!saved) return false;
    const completion = JSON.parse(saved);
    return completion.isComplete;
  };

  const handlePlayClick = () => {
    const lastUnlockedLevelId = firstMinuteArm() === 'new' ? firstUnfinishedLevel() : findLastUnlockedLevel();
    setMatchFiveLevelVia('play');
    logMatchFiveStart('home', lastUnlockedLevelId);
    navigate(`/play/${lastUnlockedLevelId}`);
  };

  return (
    <div className="home-container">
      <FallingWords />
      <div className="hero-section">
        <h1 className="title">Match Five</h1>
        <div className="subtitle">
          <p className="word-line">
            A <WordTile word="Puzzle Game" disableHover className="home-word-tile" /> where you match <WordTile word="Five" disableHover className="home-word-tile" /> words to their headings. When all your <WordTile word="Answers" disableHover className="home-word-tile" /> are <WordTile word="Right" disableHover className="home-word-tile" />, more words are revealed. Is your <WordTile word="Brain" disableHover className="home-word-tile" /> feeling <WordTile word="Smart" disableHover className="home-word-tile" /> today?
          </p>
        </div>
        
        <div className="cta-buttons">
          <button
            className="play-button"
            onClick={handlePlayClick}
          >
            Play Now
          </button>
        </div>

        {/* Plain same-origin link on purpose: it exits the CRA app back into
            the parent site (HashRouter never sees it). */}
        <p className="home-footer-link">
          <a
            href="/word-games/"
            onClick={() => logMatchFiveCrossClick('/word-games/')}
          >
            more word games at burgerfun.ca
          </a>
        </p>
      </div>
    </div>
  );
};

export default Home;
