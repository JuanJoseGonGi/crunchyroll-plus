-- Crunchyroll+ Community Curation Schema (Cloudflare D1 / SQLite)
-- SponsorBlock-style metadata curation: stores only lightweight metadata, never media files.

CREATE TABLE IF NOT EXISTS episode_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id TEXT NOT NULL,
  episode_hash_prefix TEXT NOT NULL DEFAULT '',
  track_type TEXT NOT NULL DEFAULT 'fansub' CHECK (track_type IN ('fansub', 'fandub')),
  provider TEXT NOT NULL,
  file_id TEXT,
  download_url TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT 'Community fansub',
  author TEXT NOT NULL DEFAULT '',
  video_duration REAL,
  upvotes INTEGER NOT NULL DEFAULT 0,
  downvotes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(episode_id, track_type, provider, download_url)
);

CREATE INDEX IF NOT EXISTS idx_episode_submissions_episode_id
  ON episode_submissions (episode_id);

CREATE INDEX IF NOT EXISTS idx_episode_submissions_hash_prefix
  ON episode_submissions (episode_hash_prefix);

CREATE INDEX IF NOT EXISTS idx_episode_submissions_episode_score
  ON episode_submissions (episode_id, track_type, upvotes DESC, downvotes ASC, updated_at DESC);

CREATE TABLE IF NOT EXISTS votes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL,
  episode_id TEXT NOT NULL,
  voter_hash TEXT NOT NULL,
  vote INTEGER NOT NULL CHECK (vote IN (-1, 1)),
  offset_sec REAL NOT NULL DEFAULT 0,
  weight REAL NOT NULL DEFAULT 1.0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(submission_id, voter_hash),
  FOREIGN KEY (submission_id) REFERENCES episode_submissions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_votes_episode_id
  ON votes (episode_id);

CREATE INDEX IF NOT EXISTS idx_votes_submission_vote
  ON votes (submission_id, vote);

CREATE INDEX IF NOT EXISTS idx_votes_voter_rate
  ON votes (voter_hash, updated_at DESC);
