/** Тест приёма контента: голос, фото, видео, документы. */
import { readFileSync } from "node:fs";
import { toMp3, extractAudio, extractFrames, extractTextFromFile } from "../src/media";
import { transcribeAudio, describeImage } from "../src/llm";

const ogg = readFileSync("/workspace/files/generated/speech-57125e7cd15c09d3.ogg");
const mp3 = await toMp3(ogg, "voice.ogg");
console.log("голос: ogg", ogg.length, "-> mp3", mp3.length, mp3.length > 1000 ? "OK" : "ОШИБКА");
const text = await transcribeAudio(mp3, "voice.mp3", "ru");
console.log("расшифровка:", JSON.stringify(text));

const png = readFileSync("/workspace/files/generated/image-25b7cebbe70831df.png");
const desc = await describeImage(png.toString("base64"));
console.log("фото распознано:", JSON.stringify(desc.slice(0, 700)));


// Видео: делаем ролик из озвучки и проверяем кадры + звук.
const { execSync } = await import("node:child_process");
execSync("ffmpeg -y -f lavfi -i testsrc=size=320x240:rate=10 -i /workspace/files/generated/speech-57125e7cd15c09d3.ogg -shortest -c:v libx264 -pix_fmt yuv420p /tmp/test_video.mp4", { stdio: "ignore" });
const vid = readFileSync("/tmp/test_video.mp4");
const frames = await extractFrames(vid, 2, "video.mp4");
console.log("кадров из видео:", frames.length, frames.every((f) => f.length > 1000) ? "OK" : "ОШИБКА");
const vAudio = await extractAudio(vid, "video.mp4");
console.log("аудио из видео:", vAudio ? vAudio.length + " байт" : "нет");
if (vAudio) {
  const vmp3 = await toMp3(vAudio, "v.mp3");
  const vt = await transcribeAudio(vmp3, "v.mp3", "ru");
  console.log("расшифровка видео:", JSON.stringify(vt.slice(0, 200)));
}
