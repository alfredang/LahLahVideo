import SwiftUI

/// The playhead stays in the middle and the clips slide under it, so a thumb can scrub anywhere.
struct TimelineStrip: View {
    @Bindable var model: EditorModel
    @State private var scale: CGFloat = 60 // points per second
    @State private var pinchStart: CGFloat?
    @State private var dragStart: Double?
    @State private var trimmed: CGFloat = 0
    @State private var moving: (id: String, dx: CGFloat)?

    private var lanes: [Track] {
        model.project.tracks.filter { t in t.type == .main || model.project.clips.contains { $0.trackId == t.id } }
    }

    var body: some View {
        GeometryReader { g in
            let origin = g.size.width / 2 - model.time * scale
            ZStack(alignment: .topLeading) {
                Brand.back.contentShape(Rectangle()).onTapGesture { model.selection = nil }
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 5) {
                        ruler(origin, g.size.width)
                        ForEach(lanes) { lane($0, origin, g.size.width) }
                    }
                    .frame(width: g.size.width, alignment: .leading).padding(.bottom, 8)
                }
                Capsule().fill(Brand.ember).frame(width: 3).padding(.vertical, 2).offset(x: g.size.width / 2 - 1.5).allowsHitTesting(false)
            }
            .clipped()
            .gesture(scrub)
            .simultaneousGesture(MagnifyGesture().onChanged { v in
                if pinchStart == nil { pinchStart = scale }
                scale = clamp(pinchStart! * v.magnification, 12, 300)
            }.onEnded { _ in pinchStart = nil })
        }
        .accessibilityIdentifier("timeline")
    }

    private var scrub: some Gesture {
        DragGesture(minimumDistance: 6).onChanged { v in
            guard moving == nil, pinchStart == nil else { return }
            if dragStart == nil {
                guard abs(v.translation.width) >= abs(v.translation.height) else { return }
                dragStart = model.time; model.pause(); model.scrubbing = true
            }
            model.seek(dragStart! - v.translation.width / scale)
        }.onEnded { _ in dragStart = nil; model.scrubbing = false }
    }

    private func ruler(_ origin: CGFloat, _ width: CGFloat) -> some View {
        Canvas { ctx, size in
            let step = [0.5, 1, 2, 5, 10, 30, 60].first { $0 * scale >= 56 } ?? 60
            var t = max(0, (-origin / scale / step).rounded(.down) * step)
            while origin + t * scale < size.width {
                let label = step < 1 ? clock(t, tenths: true) : clock(t)
                ctx.draw(Text(label).font(.system(size: 10).monospacedDigit()).foregroundStyle(Brand.muted), at: CGPoint(x: origin + t * scale, y: 9))
                t += step
            }
        }
        .frame(width: width, height: 18).accessibilityHidden(true)
    }

    private func lane(_ t: Track, _ origin: CGFloat, _ width: CGFloat) -> some View {
        let height: CGFloat = t.type == .main ? 56 : 32
        let visible = model.project.clips(on: t.id).filter { origin + $0.end * scale > -60 && origin + $0.start * scale < width + 60 }
        return ZStack(alignment: .topLeading) {
            Color.clear
            ForEach(visible) { c in
                block(c, t, height)
                    .offset(x: origin + c.start * scale + (moving?.id == c.id ? moving!.dx : 0))
                    .zIndex(moving?.id == c.id ? 2 : model.selection == c.id ? 1 : 0)
            }
        }
        .frame(width: width, height: height, alignment: .topLeading)
    }

    private func block(_ c: Clip, _ t: Track, _ height: CGFloat) -> some View {
        let on = model.selection == c.id
        let w = max(6, c.duration * scale - 1)
        return ZStack(alignment: .leading) {
            RoundedRectangle(cornerRadius: 7).fill(color(c))
            if c.type == .video || c.type == .image, let m = model.project.media(of: c) { FilmStrip(media: m, clip: c, width: w, height: height).clipShape(RoundedRectangle(cornerRadius: 7)) }
            if c.type != .video && c.type != .image { Text(name(c)).font(.caption2.weight(.medium)).lineLimit(1).foregroundStyle(Brand.ink).padding(.horizontal, 8) }
            if t.type == .main, c.transitionIn != nil {
                Image(systemName: "arrow.left.arrow.right").font(.system(size: 9, weight: .bold)).padding(4).background(Brand.ember, in: Circle()).foregroundStyle(Brand.onEmber).padding(2)
            }
            if on {
                RoundedRectangle(cornerRadius: 7).strokeBorder(Brand.ember, lineWidth: 2.5)
                HStack { handle(c, .start); Spacer(minLength: 0); handle(c, .end) }
            }
        }
        .frame(width: w, height: height)
        .contentShape(Rectangle())
        .onTapGesture { model.selection = on ? nil : c.id }
        .gesture(LongPressGesture(minimumDuration: 0.3).sequenced(before: DragGesture(minimumDistance: 0)).onChanged { v in
            if case .second(true, let d) = v {
                if moving == nil { model.pause(); model.selection = c.id; UIImpactFeedbackGenerator(style: .medium).impactOccurred() }
                moving = (c.id, d?.translation.width ?? 0)
            }
        }.onEnded { _ in
            if let m = moving { model.edit { $0.move(m.id, to: c.start + m.dx / scale) } }
            moving = nil
        })
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(name(c)), \(clock(c.duration, tenths: true)) long, at \(clock(c.start, tenths: true))")
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("clip-\(c.type.rawValue)")
    }

    private func handle(_ c: Clip, _ edge: Project.Edge) -> some View {
        RoundedRectangle(cornerRadius: 4).fill(Brand.ember).frame(width: 12)
            .overlay(Capsule().fill(Brand.onEmber).frame(width: 2, height: 14))
            .contentShape(Rectangle().inset(by: -10))
            .highPriorityGesture(DragGesture(minimumDistance: 1, coordinateSpace: .global).onChanged { v in
                model.pause()
                let step = v.translation.width - trimmed
                trimmed = v.translation.width
                model.edit("trim-\(c.id)") { $0.trim(c.id, edge, by: step / scale) }
            }.onEnded { _ in trimmed = 0; model.commit() })
    }

    private func name(_ c: Clip) -> String {
        switch c.type {
        case .text: return c.text?.content.replacingOccurrences(of: "\n", with: " ") ?? "Text"
        case .sticker: return c.sticker ?? "Sticker"
        default: return c.label ?? model.project.media(of: c)?.name ?? "Missing clip"
        }
    }
    private func color(_ c: Clip) -> Color {
        switch c.type {
        case .text: return Brand.text
        case .sticker: return Brand.sticker
        case .audio: return Brand.audio
        default: return Brand.video
        }
    }
}

struct FilmStrip: View {
    let media: MediaItem
    let clip: Clip
    let width: CGFloat
    let height: CGFloat
    @State private var frames: [UIImage] = []
    private var tile: CGFloat { height * min(1.8, max(0.56, (media.width ?? 1) / max(1, media.height ?? 1))) }
    private var count: Int { min(8, max(1, Int((width / tile).rounded(.up)))) }

    var body: some View {
        HStack(spacing: 0) {
            ForEach(0..<Int((width / tile).rounded(.up)), id: \.self) { i in
                if !frames.isEmpty { Image(uiImage: frames[min(frames.count - 1, i * frames.count / max(1, Int((width / tile).rounded(.up))))]).resizable().scaledToFill().frame(width: tile, height: height).clipped() }
            }
        }
        .frame(width: width, height: height, alignment: .leading)
        .task(id: "\(media.id)-\(count)-\(Int(clip.inPoint))") {
            var out: [UIImage] = []
            for i in 0..<(media.kind == .image ? 1 : count) {
                let t = clip.inPoint + clip.duration * clip.speed * (Double(i) + 0.5) / Double(count)
                if let f = await MediaStore.thumbnail(media, at: t, side: 160) { out.append(f) }
                if Task.isCancelled { return }
            }
            frames = out
        }
    }
}
