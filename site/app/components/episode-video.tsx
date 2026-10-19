import { useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import type { Episode } from "@/lib/episodes";
import "../episode-video.css";

export function EpisodeVideo({ episode, priority = false }: { episode: Episode; priority?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const minutes = Math.floor(episode.durationSeconds / 60);
  const seconds = String(episode.durationSeconds % 60).padStart(2, "0");

  useEffect(() => {
    if (started) video.current?.focus();
  }, [started]);

  function play(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const player = video.current;
    if (!player) return;
    event.preventDefault();
    // No media source exists until this gesture, even in prerendered HTML.
    player.src = episode.video;
    setStarted(true);
    void player.play().catch(() => {
      // Native controls remain available if the browser declines playback.
      if (player.error) setFailed(true);
    });
  }

  if (!episode.video) {
    return (
      <div className="episode-player">
        <div className="episode-player-stage">
          <img className="episode-still" src={episode.poster} alt={episode.title}
            width={720} height={1280} loading={priority ? "eager" : "lazy"}
            fetchPriority={priority ? "high" : "auto"} />
        </div>
      </div>
    );
  }

  return (
    <div className="episode-player">
      <div className="episode-player-stage">
        <video
          ref={video}
          hidden={!started}
          controls
          playsInline
          preload="none"
          poster={started ? episode.poster : undefined}
          width={720}
          height={1280}
          aria-label={episode.title}
          tabIndex={0}
          onError={() => setFailed(true)}
        />
        {!started && (
          <a className="episode-play" href={episode.video} onClick={play} aria-label={`Play ${episode.title}, ${episode.durationSeconds} seconds`}>
            <img
              src={episode.poster}
              alt={`Poster for ${episode.title}`}
              width={720}
              height={1280}
              loading={priority ? "eager" : "lazy"}
              fetchPriority={priority ? "high" : "auto"}
            />
            <span className="episode-play-label">
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m9 5 11 7L9 19V5Z" fill="currentColor" /></svg>
              <span>Play episode</span>
              <span className="episode-play-time">{minutes}:{seconds}</span>
            </span>
          </a>
        )}
      </div>
      {failed && (
        <p className="episode-player-error" role="alert">
          Having trouble playing? <a className="text-link" href={episode.video}>Open the video</a> or <a className="text-link" href={`/how-it-works#${episode.slug}`}>read the story</a>.
        </p>
      )}
    </div>
  );
}
