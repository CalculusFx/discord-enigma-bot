import { spawn } from 'child_process';

function buildYtdlpArgs(extraArgs = []) {
    const args = [
        '--extractor-args', 'youtube:player_client=tv,web',
        '--no-update',
    ];
    if (process.env.YOUTUBE_COOKIES_FILE) {
        args.push('--cookies', process.env.YOUTUBE_COOKIES_FILE);
    }
    return [...args, ...extraArgs];
}

/**
 * ดึง audio stream จาก YouTube ด้วย yt-dlp
 * @param {string} url - YouTube URL
 * @returns {ReadableStream} - FFmpeg stream สำหรับ Discord
 */
export function getYtAudioStream(url) {
    const ytdlp = spawn('yt-dlp', buildYtdlpArgs([
        '-f', 'bestaudio',
        '-o', '-',
        url
    ]));

    ytdlp.on('error', (err) => {
        console.error('[ytDlpAudio Debug]: yt-dlp process error:', err);
    });
    ytdlp.on('close', (code, signal) => {
        console.warn(`[ytDlpAudio Debug]: yt-dlp process closed (code: ${code}, signal: ${signal})`);
    });

    // ffmpeg แปลง stream เป็น opus สำหรับ Discord
    const ffmpeg = spawn('ffmpeg', [
        '-i', 'pipe:0',
        '-f', 'opus',
        '-ar', '48000',
        '-ac', '2',
        '-application', 'audio',
        '-loglevel', 'quiet',
        'pipe:1'
    ]);

    ffmpeg.on('error', (err) => {
        console.error('[ytDlpAudio Debug]: ffmpeg process error:', err);
    });
    ffmpeg.on('close', (code, signal) => {
        console.warn(`[ytDlpAudio Debug]: ffmpeg process closed (code: ${code}, signal: ${signal})`);
    });

    // pipe yt-dlp -> ffmpeg
    // ต้องมี error listener บน stdin เสมอ: ถ้า ffmpeg ปิดก่อน yt-dlp เขียนเสร็จจะเกิด EPIPE
    // ซึ่งถ้าไม่มีคนรับจะกลายเป็น uncaughtException แล้วบอทรีสตาร์ททั้งตัว
    ffmpeg.stdin.on('error', (err) => {
        if (err?.code !== 'EPIPE') console.error('[ytDlpAudio Debug]: ffmpeg.stdin error:', err);
    });
    ytdlp.stdout.on('error', (err) => {
        console.error('[ytDlpAudio Debug]: yt-dlp.stdout error:', err);
    });
    ytdlp.stdout.pipe(ffmpeg.stdin);

    // ปิดอีกฝั่งเมื่อฝั่งใดฝั่งหนึ่งจบ กัน process ค้าง (zombie yt-dlp/ffmpeg)
    ffmpeg.on('close', () => { if (ytdlp.exitCode === null) ytdlp.kill('SIGKILL'); });
    ytdlp.on('error', () => { if (ffmpeg.exitCode === null) ffmpeg.kill('SIGKILL'); });

    ytdlp.stderr.on('data', data => {
        console.error('[yt-dlp]', data.toString());
    });
    ffmpeg.stderr.on('data', data => {
        console.error('[ffmpeg]', data.toString());
    });

    ffmpeg.stdout.on('error', (err) => {
        console.error('[ytDlpAudio Debug]: ffmpeg.stdout error:', err);
    });
    ffmpeg.stdout.on('close', () => {
        console.warn('[ytDlpAudio Debug]: ffmpeg.stdout closed!');
    });

    return ffmpeg.stdout;
}
