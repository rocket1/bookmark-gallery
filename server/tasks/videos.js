// Media › Videos › "Save videos", for videos that play inside a page (see lib/videos.js).
//
//   POST /v1/tasks/save-video    { url }  → { job, state, progress }   (starts yt-dlp; 501 no_yt_dlp if it isn't installed)
//   POST /v1/tasks/video-status  { job }  → { job, state, progress: { part, parts, received, total, fraction },
//                                            file?: { name, size, type, path }, error?: { code, message } }
//   POST /v1/tasks/video-cancel  { job }  → { cancelled }   (stops it and deletes what it downloaded)
//   POST /v1/tasks/video-done    { job }  → { ok }          (the extension has the file: delete the temporary copy)
//   GET  /v1/files/<token>                → the finished file (file.path above)
//
// Only the page's address is sent here. yt-dlp then downloads the video from that site, without
// the browser's cookies, so videos that need a sign-in fail with "Needs a sign-in".
export function videoTasks(saver) {
  return {
    saveVideo: (input) => saver.start(input),
    videoStatus: (input) => saver.status(input),
    videoCancel: (input) => saver.cancel(input),
    videoDone: (input) => saver.done(input),
    file: (ctx, match) => saver.serveFile(ctx, match[1]),
  };
}
