import { Link } from "react-router";

import { EpisodeVideo } from "@/components/episode-video";
import { EPISODES, videoObject } from "@/lib/episodes";
import { MEMORY_STEPS } from "@/lib/memory-steps";
import { pageMeta } from "@/lib/seo";

import "../how-it-works.css";

const FRAME_HEIGHTS = [
  [854, 854, 854, 854, 854],
  [852, 854, 852, 852, 852],
  [852, 852, 852, 852, 852],
  [854, 852, 852, 852, 852],
  [852, 852, 852, 852, 852],
  [852, 852, 852, 852, 852],
  [852, 852, 852, 852, 852],
  [852, 852, 852, 852, 852],
  [854, 852, 854, 852, 852],
  [852, 852, 854, 852, 852],
];

export function meta() {
  return pageMeta({
    path: "/how-it-works",
    title: "Tock & Nib: how MemIndex works | MemIndex",
    description:
      "Meet Tock the robot and Nib the owl. Ten short stories explain how MemIndex helps your AI agent capture, remember and recall its work.",
    jsonLd: EPISODES.map(videoObject),
  });
}

export default function HowItWorks() {
  return (
    <div className="story-page">
      <section className="container story-intro">
        <p className="eyebrow">How MemIndex works</p>
        <h1>Tock builds.<br />Nib remembers.</h1>
        <p className="story-opening">
          A brilliant little robot. A forgetful morning. And an owl with a notebook.
        </p>
        <div className="story-explanation">
          <p>
            Meet Tock and Nib. Tock, the robot, is your AI coding agent: good at
            building, but starting each new session without the story of yesterday.
            Nib, the little owl, is MemIndex. Nib watches the work, saves the
            important parts, and brings back a small page when Tock starts again.
          </p>
          <p>
            Follow their story in ten chapters, with pictures and films along the way.
            It is the same idea in your own workshop: keep what you learned,
            find it when you need it, and carry on from there.
          </p>
        </div>
      </section>

      <section className="container story-memory" aria-label="How memory works">
        <ol>
          {MEMORY_STEPS.map((step, index) => (
            <li key={step.label}>
              <p className="story-step-label"><span>{index + 1}</span>{step.label}</p>
              <h2>{step.title}</h2>
              <p>{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <nav className="container story-contents" aria-labelledby="story-contents-title">
        <div>
          <h2 id="story-contents-title">The story so far</h2>
          <p>Start at the beginning, or turn to a chapter.</p>
        </div>
        <ol>
          {EPISODES.map((episode) => (
            <li key={episode.slug}>
              <a href={`#${episode.slug}`}>
                <span>{String(episode.number).padStart(2, "0")}</span>
                {episode.title}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <div className="container story-chapters">
        {EPISODES.map((episode, episodeIndex) => (
          <article
            className="story-chapter"
            id={episode.slug}
            key={episode.slug}
            aria-labelledby={`chapter-${episode.slug}`}
          >
            <header className="story-chapter-heading">
              <p className="story-chapter-number">Chapter {String(episode.number).padStart(2, "0")}</p>
              <h2 id={`chapter-${episode.slug}`}>{episode.title}</h2>
              <p>{episode.description.split("\n\n")[0]}</p>
            </header>
            <div className="story-chapter-reading">
              <div className="story-chapter-film">
                <EpisodeVideo episode={episode} />
                {episode.video && <p>{episode.durationSeconds} seconds</p>}
              </div>
              <div className="story-narration" id={`narration-${episode.slug}`}>
                <h3>{episode.video ? "The narration" : "The story"}</h3>
                {episode.scriptLines.map((line, lineIndex) => <p key={lineIndex}>{line}</p>)}
              </div>
            </div>
            <figure className="story-pictures">
              <figcaption>The story in five pictures</figcaption>
              <ol>
                {episode.frames.map((frame, frameIndex) => (
                  <li key={frame}>
                    <img
                      src={frame}
                      alt={episode.frameAlts[frameIndex]}
                      width={480}
                      height={FRAME_HEIGHTS[episodeIndex][frameIndex]}
                      loading="lazy"
                      decoding="async"
                    />
                    <span aria-hidden="true">{frameIndex + 1}</span>
                  </li>
                ))}
              </ol>
            </figure>
          </article>
        ))}
      </div>

      <section className="container story-next">
        <div>
          <p className="eyebrow">Your next chapter</p>
          <h2>A memory of your own.</h2>
        </div>
        <div>
          <p>
            Bring the important parts of your work into the next session.
            Run MemIndex yourself, or let us look after your memory
            with hosting. Lite starts with a 30-day trial, then $30 a month.
          </p>
          <div className="button-row">
            <Link to="/pricing" className="button button-primary">Explore hosting</Link>
            <Link to="/self-host" className="button button-secondary">Run it yourself</Link>
          </div>
          <Link to="/integrations" className="text-link">Find your agent</Link>
        </div>
      </section>
    </div>
  );
}
