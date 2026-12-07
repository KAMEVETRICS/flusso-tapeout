import type { ContentAsset, DeliveryPack } from "./schemas";

// A post's images: its visual briefs that were made into images.
export function postImages(pack: Pick<DeliveryPack, "visualBriefs">, assetId: string) {
  return pack.visualBriefs.filter((brief) => brief.assetId === assetId && brief.status === "generated").map((brief) => ({ id: brief.id, altText: brief.altText }));
}

// The text Flusso hands over for one post: what the Copy button copies, and what a receipt hashes.
export function assetBodyText(asset: ContentAsset) {
  if (asset.contentFormat === "thread" && asset.threadPosts.length) {
    return asset.threadPosts.map((post, index) => `${index + 1}. ${post}`).join("\n\n");
  }
  if (asset.article) {
    return [
      asset.title,
      asset.article.subtitle,
      asset.article.introduction,
      ...asset.article.sections.flatMap((section) => [section.heading, section.body]),
      asset.article.conclusion,
      asset.article.tags.join(", ")
    ].filter(Boolean).join("\n\n");
  }
  if (asset.contentFormat === "carousel" && asset.slides.length) {
    const slides = asset.slides.map((slide, index) => `Slide ${index + 1}: ${slide.headline}\n${slide.body}`);
    return [...slides, "Caption:\n" + asset.copy].join("\n\n");
  }
  if (asset.videoScript) {
    const beats = asset.videoScript.beats.map(
      (beat, index) => `${index + 1}. Visual: ${beat.visual}\nVoiceover: ${beat.voiceover}\nOn screen: ${beat.onScreenText}`
    );
    return ["Hook: " + asset.videoScript.hook, ...beats, "Caption:\n" + asset.copy].join("\n\n");
  }
  return asset.copy;
}
