export type VideoFramePosition = "first" | "last" | "current";

export async function captureVideoFrame(source: string, position: VideoFramePosition, currentTime = 0) {
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.preload = "auto";
    try {
        const loaded = waitForVideo(video, "loadedmetadata");
        video.src = source;
        video.load();
        await loaded;
        if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration)) throw new Error("视频尺寸或时长不可用");
        const end = Math.max(0, video.duration - 0.001);
        const time = position === "first" ? 0 : position === "last" ? end : Math.max(0, Math.min(Number.isFinite(currentTime) ? currentTime : 0, end));
        if (time > 0) {
            const seeked = waitForVideo(video, "seeked");
            video.currentTime = time;
            await seeked;
        } else if (video.readyState < 2) await waitForVideo(video, "loadeddata");
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法创建截图画布");
        context.drawImage(video, 0, 0);
        return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("视频截图失败")), "image/png"));
    } finally {
        video.removeAttribute("src");
        video.load();
    }
}

function waitForVideo(video: HTMLVideoElement, name: "loadedmetadata" | "loadeddata" | "seeked") {
    return new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
            clearTimeout(timer);
            video.removeEventListener(name, done);
            video.removeEventListener("error", fail);
            error ? reject(error) : resolve();
        };
        const done = () => finish();
        const fail = () => finish(new Error("读取视频帧失败，请确认视频允许跨域读取"));
        const timer = setTimeout(() => finish(new Error("读取视频帧超时")), 15000);
        video.addEventListener(name, done, { once: true });
        video.addEventListener("error", fail, { once: true });
    });
}
