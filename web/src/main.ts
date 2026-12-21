import './style.css';
import './story/story.css';
import { startProof } from './proof';
import { mountMusic } from './story/music';
import { parseSceneHash } from './story/scenes';
import { mountStory } from './story/story';

// Two views on one page: the comic (default) and the engineers' proof (#proof).
const storyView = document.getElementById('story-view')!;
const proofView = document.getElementById('proof-view')!;
const music = mountMusic(document.getElementById('sound') as HTMLButtonElement);
const story = mountStory(music.cue);

function route(): void {
  const proof = location.hash === '#proof';
  storyView.hidden = proof;
  proofView.hidden = !proof;
  document.body.dataset.view = proof ? 'proof' : 'story';
  music.setActive(!proof);
  if (proof) {
    story.pause();
    startProof();
    window.scrollTo(0, 0);
  } else {
    story.resume(parseSceneHash(location.hash));
  }
}

window.addEventListener('hashchange', route);
route();
