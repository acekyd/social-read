# social-read

Share a Reel, a YouTube link or a screenshot with your agent. Ask what’s on screen, what the speaker said, or when the demo starts. **No API key needed.**

## Paste this into Codex or Claude Code

```text
Install the social-read skill for this project from
https://github.com/acekyd/social-read/releases/download/v0.2.0/social-read.zip

Extract the social-read folder into .agents/skills/ for Codex or
.claude/skills/ for Claude Code. Preserve existing skills and instructions.
Check for Node.js 22+, current yt-dlp and FFmpeg (including ffprobe).
Run the skill's inspect.mjs with --check. Ask before installing missing
tools or downloading a speech model. Tell me what's ready.
```

Open a new session in that project, paste a link or attach a file, and try one of these.

> Where does the screen recording start? Show me the frame and timestamp.

> What does the screenshot say? Which parts are too small to read?

> Give me a timestamped transcript and tell me where it came from.

## What your agent can check

- **Video** · For accessible YouTube, Instagram, TikTok and X clips, the agent can inspect the video directly if supported, or open timestamped frames and zoom in on a moment.
- **Images** · A vision-capable agent can open photos, screenshots and post previews. Sometimes a platform only exposes a cover. X photo expansion asks permission to share the post ID with [FxTwitter](https://docs.fxembed.com/).
- **Speech** · The skill checks for subtitles first. Without them, [Whisper](https://github.com/openai/whisper) or [Parakeet MLX](https://github.com/senstella/parakeet-mlx) can transcribe locally. First use may download model weights.

Use public media you’re allowed to process. If a site blocks access or a clip exceeds 20 minutes, attach the relevant excerpt. The agent should tell you what it could verify. Generated files stay in a temporary folder on your machine.

<details>
<summary>Optional YouTube stats and connected tools</summary>

[Enable YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com), then [create an API key](https://console.cloud.google.com/apis/credentials) restricted to that API. Set `YOUTUBE_API_KEY` in your agent’s environment for public counts, duration and a description excerpt. Keep keys out of chat.

[vidIQ MCP](https://vidiq.com/mcp/) can help with transcripts and research. [Credits may apply](https://support.vidiq.com/en/articles/15082430-vidiq-mcp). [YouTube Studio MCP](https://github.com/i1s-abhishek/youtube-studio-mcp/blob/main/docs/setup-google-oauth.md) uses Google sign-in for your own channel analytics. Both are separate from the skill.

</details>

Already using v0.1? Your text lookup still works. [Read the skill instructions](skills/social-read/SKILL.md) · [MIT](LICENSE)
