import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

// next/image needs the Next runtime; a plain <img> is enough to test the gallery's behaviour.
vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) => {
    const { fill: _fill, priority: _priority, sizes: _sizes, ...rest } = props;
    return createElement("img", rest);
  },
}));

const { PhotoGallery } = await import("@/app/vehicule/[id]/PhotoGallery");

const SRCS = ["https://x/0.jpg", "https://x/1.jpg", "https://x/2.jpg"];

function mainSrc(): string | null {
  return screen.getByAltText(/photo \d+ sur 3/).getAttribute("src");
}

describe("PhotoGallery", () => {
  it("navigue avec les flèches, en boucle, et met le compteur à jour", () => {
    render(createElement(PhotoGallery, { srcs: SRCS, alt: "Hino L7" }));
    expect(screen.getByText("1 / 3")).toBeTruthy();
    expect(mainSrc()).toBe(SRCS[0]);

    fireEvent.click(screen.getByLabelText("Photo suivante"));
    expect(screen.getByText("2 / 3")).toBeTruthy();
    expect(mainSrc()).toBe(SRCS[1]);

    fireEvent.click(screen.getByLabelText("Photo précédente"));
    fireEvent.click(screen.getByLabelText("Photo précédente"));
    expect(screen.getByText("3 / 3")).toBeTruthy();
    expect(mainSrc()).toBe(SRCS[2]);
  });

  it("change de photo au clic sur une miniature", () => {
    render(createElement(PhotoGallery, { srcs: SRCS, alt: "Hino L7" }));
    fireEvent.click(screen.getByLabelText("Photo 3 sur 3"));
    expect(mainSrc()).toBe(SRCS[2]);
    expect(screen.getByLabelText("Photo 3 sur 3").getAttribute("aria-current")).toBe("true");
  });

  it("répond aux touches ← → mais pas pendant la saisie dans un champ", () => {
    render(createElement(PhotoGallery, { srcs: SRCS, alt: "Hino L7" }));
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("2 / 3")).toBeTruthy();

    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "ArrowRight" });
    expect(screen.getByText("2 / 3")).toBeTruthy();
    input.remove();
  });

  it("précharge la photo suivante", () => {
    const { container } = render(createElement(PhotoGallery, { srcs: SRCS, alt: "Hino L7" }));
    const srcs = [...container.querySelectorAll("img[aria-hidden]")].map((i) => i.getAttribute("src"));
    expect(srcs).toContain(SRCS[1]);
  });

  it("une seule photo : ni flèches, ni compteur, ni miniatures", () => {
    render(createElement(PhotoGallery, { srcs: [SRCS[0]], alt: "Hino L7" }));
    expect(screen.getByAltText("Hino L7").getAttribute("src")).toBe(SRCS[0]);
    expect(screen.queryByLabelText("Photo suivante")).toBeNull();
    expect(screen.queryByText(/\d+ \/ \d+/)).toBeNull();
    expect(screen.queryByLabelText(/sur 1/)).toBeNull();
  });

  it("aucune photo : image de remplacement", () => {
    render(createElement(PhotoGallery, { srcs: [], alt: "Hino L7" }));
    expect(screen.getByText("Photos à venir")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });
});
