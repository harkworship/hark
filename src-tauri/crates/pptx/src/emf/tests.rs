use base64::Engine;

use super::bitmap::{decode_dib, packed_bits_offset};
use super::*;

pub(crate) fn rec(ty: u32, body: &[u8]) -> Vec<u8> {
    let mut v = ty.to_le_bytes().to_vec();
    v.extend(((body.len() + 8) as u32).to_le_bytes());
    v.extend_from_slice(body);
    v
}

pub(crate) fn ints(vals: &[i32]) -> Vec<u8> {
    vals.iter().flat_map(|v| v.to_le_bytes()).collect()
}

pub(crate) fn emf(records: &[Vec<u8>]) -> Vec<u8> {
    let mut h = ints(&[0, 0, 199, 99, 0, 0, 5000, 2500]);
    h.extend(0x464d_4520u32.to_le_bytes());
    h.extend(ints(&[0x10000, 0, 1, 0, 0]));
    h.extend(ints(&[200, 100, 100, 50]));
    let mut out = rec(1, &h);
    // pad the header record to 88 bytes
    out.resize(88, 0);
    out[4..8].copy_from_slice(&88u32.to_le_bytes());
    for r in records {
        out.extend_from_slice(r);
    }
    out.extend(rec(14, &ints(&[0, 16, 20])));
    out
}

fn brush(index: i32, rgb: u32) -> Vec<u8> {
    rec(39, &ints(&[index, 0, rgb.cast_signed(), 0]))
}
fn pen(index: i32, style: i32, width: i32, rgb: u32) -> Vec<u8> {
    rec(38, &ints(&[index, style, width, 0, rgb.cast_signed()]))
}
fn select(i: u32) -> Vec<u8> {
    rec(37, &i.to_le_bytes())
}

fn convert(records: &[Vec<u8>]) -> SvgResult {
    emf_to_svg(&emf(records)).expect("an svg")
}

#[test]
fn rectangle_with_a_brush_and_pen() {
    let r = convert(&[
        brush(1, 0x0000_00ff),
        pen(2, 0, 3, 0x00ff_0000),
        select(1),
        select(2),
        rec(43, &ints(&[10, 20, 110, 70])),
    ]);
    assert!(r.complete);
    assert!(r.svg.starts_with("<svg"), "{}", r.svg);
    assert!(r.svg.contains("viewBox=\"0 0 199 99\""), "{}", r.svg);
    assert!(r.svg.contains("M10 20L110 20L110 70L10 70Z"), "{}", r.svg);
    assert!(r.svg.contains("fill=\"#ff0000\""), "{}", r.svg);
    assert!(
        r.svg.contains("stroke=\"#0000ff\" stroke-width=\"3\""),
        "{}",
        r.svg
    );
}

#[test]
fn a_drawing_can_ask_for_every_brush_and_pen_windows_keeps() {
    // The black pen first, so an outline is there to take away. The answer is the shape's own part.
    let drawn = |index: u32| {
        let svg = convert(&[select(0x8000_0000 | index), rec(43, &ints(&[0, 0, 5, 5]))]).svg;
        svg.split_once("<path").unwrap().1.to_string()
    };
    for (index, colour) in ["#ffffff", "#c0c0c0", "#808080", "#404040", "#000000"].iter().enumerate() {
        let svg = drawn(index as u32);
        assert!(svg.contains(&format!("fill=\"{colour}\"")), "brush {index}: {svg}");
    }
    assert!(drawn(5).contains("fill=\"none\""), "{}", drawn(5));
    for (index, line) in [(6, "stroke=\"#ffffff\""), (7, "stroke=\"#000000\"")] {
        assert!(drawn(index).contains(line), "pen {index}: {}", drawn(index));
    }
    assert!(!drawn(8).contains("stroke=\"#"), "{}", drawn(8));
}

#[test]
fn polygon16_and_polyline32() {
    let mut body = ints(&[0, 0, 100, 100, 3]);
    for (x, y) in [(0i16, 0i16), (50, 0), (25, 40)] {
        body.extend(x.to_le_bytes());
        body.extend(y.to_le_bytes());
    }
    let mut line = ints(&[0, 0, 100, 100, 2, 5, 5, 60, 60]);
    line.truncate(36);
    let r = convert(&[rec(86, &body), rec(4, &line)]);
    assert!(r.complete);
    assert!(r.svg.contains("M0 0L50 0L25 40Z"), "{}", r.svg);
    assert!(r.svg.contains("M5 5L60 60"), "{}", r.svg);
}

#[test]
fn a_line_with_too_many_points_is_left_out() {
    let n = 500_001;
    let mut body = ints(&[0, 0, 100, 100, n]);
    body.resize(body.len() + n as usize * 4, 0);
    let r = convert(&[rec(87, &body)]);
    assert!(!r.complete);
    assert!(!r.svg.contains("<path"));
}

#[test]
fn paths_fill_when_the_path_ends() {
    let r = convert(&[
        brush(1, 0x0000_ff00),
        select(1),
        rec(59, &[]),
        rec(27, &ints(&[0, 0])),
        rec(54, &ints(&[40, 0])),
        rec(54, &ints(&[40, 40])),
        rec(61, &[]),
        rec(60, &[]),
        rec(62, &ints(&[0, 0, 0, 0])),
    ]);
    assert!(r.complete);
    assert_eq!(r.svg.matches("<path").count(), 1, "{}", r.svg);
    assert!(r.svg.contains("d=\"M0 0L40 0L40 40Z\""), "{}", r.svg);
    assert!(r.svg.contains("fill=\"#00ff00\""), "{}", r.svg);
}

#[test]
fn a_loose_line_is_stroked_only() {
    let r = convert(&[rec(27, &ints(&[1, 2])), rec(54, &ints(&[30, 40]))]);
    assert!(
        r.svg.contains("d=\"M1 2L30 40\" fill=\"none\""),
        "{}",
        r.svg
    );
}

#[test]
fn ellipse_uses_beziers() {
    let r = convert(&[rec(42, &ints(&[0, 0, 100, 50]))]);
    assert!(r.svg.contains("M100 25C100 38.81"), "{}", r.svg);
    assert_eq!(r.svg.matches('C').count(), 4);
}

#[test]
fn a_line_after_a_curve_goes_on_from_the_curves_end() {
    // Its own start first, then with none, so it starts where the pen is.
    let own_start = ints(&[0, 0, 100, 100, 4, 1, 2, 10, 0, 20, 0, 30, 9]);
    let no_start = ints(&[0, 0, 100, 100, 3, 10, 0, 20, 0, 30, 9]);
    for (ty, curve) in [(2, own_start), (5, no_start)] {
        let svg = convert(&[rec(ty, &curve), rec(54, &ints(&[60, 60]))]).svg;
        assert!(svg.contains("C10 0 20 0 30 9\""), "{svg}");
        assert!(svg.contains("d=\"M30 9L60 60\""), "{svg}");
    }
}

#[test]
fn window_and_viewport_scale_the_drawing() {
    let r = convert(&[
        rec(17, &8u32.to_le_bytes()),
        rec(9, &ints(&[100, 100])),
        rec(11, &ints(&[200, 200])),
        rec(43, &ints(&[10, 10, 20, 20])),
    ]);
    assert!(r.complete);
    assert!(r.svg.contains("M20 20L40 20L40 40L20 40Z"), "{}", r.svg);
}

#[test]
fn world_transform_translates_and_modify_multiplies() {
    let xf = |vals: [f32; 6]| -> Vec<u8> { vals.iter().flat_map(|v| v.to_le_bytes()).collect() };
    let mut set = xf([1.0, 0.0, 0.0, 1.0, 100.0, 50.0]);
    let r = convert(&[rec(35, &set), rec(43, &ints(&[0, 0, 10, 10]))]);
    assert!(r.svg.contains("M100 50L110 50L110 60L100 60Z"), "{}", r.svg);
    set = xf([2.0, 0.0, 0.0, 2.0, 0.0, 0.0]);
    set.extend(3u32.to_le_bytes());
    let r = convert(&[
        rec(35, &xf([1.0, 0.0, 0.0, 1.0, 10.0, 0.0])),
        rec(36, &set),
        rec(43, &ints(&[0, 0, 10, 10])),
    ]);
    // right-multiply: the old translation applies first, then the scale
    assert!(r.svg.contains("M20 0L40 0L40 20L20 20Z"), "{}", r.svg);
}

#[test]
fn restore_dc_brings_back_the_old_brush() {
    let r = convert(&[
        brush(1, 0x0000_00ff),
        brush(2, 0x00ff_0000),
        select(1),
        rec(33, &[]),
        select(2),
        rec(34, &(-1i32).to_le_bytes()),
        rec(43, &ints(&[0, 0, 5, 5])),
    ]);
    assert!(r.svg.contains("fill=\"#ff0000\""), "{}", r.svg);
    assert!(!r.svg.contains("fill=\"#0000ff\""), "{}", r.svg);
}

#[test]
fn text_becomes_an_svg_text_element() {
    let text: Vec<u8> = "Hi <you>"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    let mut body = ints(&[0, 0, 100, 20, 1, 0, 0]);
    body.extend(ints(&[30, 40, 8, 76, 0, 0, 0, 0, 0, 0]));
    body.extend(&text);
    let mut font = ints(&[3, -20, 0, 0, 0, 700]);
    font.extend([1, 0, 0, 0, 0, 0, 0, 0]);
    let name: Vec<u8> = "Arial".encode_utf16().flat_map(u16::to_le_bytes).collect();
    font.extend(&name);
    font.resize(8 + 92, 0);
    let r = convert(&[
        rec(24, &0x00ff_0000u32.to_le_bytes()),
        rec(82, &font),
        select(3),
        rec(84, &body),
    ]);
    assert!(r.complete, "{}", r.svg);
    assert!(r.svg.contains(">Hi &lt;you&gt;</text>"), "{}", r.svg);
    assert!(r.svg.contains("x=\"30\" y=\"40\""), "{}", r.svg);
    assert!(
        r.svg.contains("font-family=\"Arial, sans-serif\""),
        "{}",
        r.svg
    );
    assert!(r.svg.contains("font-size=\"20\""), "{}", r.svg);
    assert!(r.svg.contains("fill=\"#0000ff\""), "{}", r.svg);
    assert!(r.svg.contains("font-weight=\"bold\""), "{}", r.svg);
}

fn dib_2x2() -> Vec<u8> {
    let mut bmi = ints(&[40, 2, 2]);
    bmi.extend(1u16.to_le_bytes());
    bmi.extend(24u16.to_le_bytes());
    bmi.extend(ints(&[0, 16, 0, 0, 0, 0]));
    bmi
}

#[test]
fn dibs_become_png_data_uris() {
    let bmi = dib_2x2();
    // two rows of two BGR pixels, each row padded to 8 bytes
    let bits = vec![255, 0, 0, 0, 255, 0, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0];
    let fixed = 80;
    let size = |n: usize| i32::try_from(n).unwrap();
    // A picture drawn from its far corner still fills the same place.
    for (x, y, w, h) in [(5, 6, 20, 10), (25, 6, -20, 10), (5, 16, 20, -10)] {
        let mut body = ints(&[0, 0, 10, 10, x, y, 0, 0, 2, 2]);
        body.extend(ints(&[
            size(fixed),
            size(bmi.len()),
            size(fixed + bmi.len()),
            size(bits.len()),
            0,
            0x00cc_0020,
            w,
            h,
        ]));
        body.extend(&bmi);
        body.extend(&bits);
        let r = convert(&[rec(81, &body)]);
        assert!(r.complete, "{}", r.svg);
        assert!(r.svg.contains("href=\"data:image/png;base64,"), "{}", r.svg);
        let place = "x=\"5\" y=\"6\" width=\"20\" height=\"10\"";
        assert!(r.svg.contains(place), "{w} by {h}: {}", r.svg);
    }
}

/// The picture's pixels, a row at a time from the top.
fn pixels(img: &super::bitmap::Image) -> Vec<[u8; 3]> {
    let b64 = img.uri.strip_prefix("data:image/png;base64,").unwrap();
    let png_bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .unwrap();
    let mut reader = png::Decoder::new(png_bytes.as_slice()).read_info().unwrap();
    let mut buf = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut buf).unwrap();
    buf.as_chunks::<3>().0.to_vec()
}

const RED: [u8; 3] = [255, 0, 0];
const GREEN: [u8; 3] = [0, 255, 0];
const BLUE: [u8; 3] = [0, 0, 255];
const WHITE: [u8; 3] = [255, 255, 255];
const BLACK: [u8; 3] = [0, 0, 0];

#[test]
fn bottom_up_dib_decodes_to_the_right_pixels() {
    let bmi = dib_2x2();
    // bottom row first: blue then green; top row: red then white
    let bits = [255, 0, 0, 0, 255, 0, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0];
    let img = decode_dib(&bmi, &bits).unwrap();
    assert_eq!((img.w, img.h), (2, 2));
    assert_eq!(pixels(&img), [RED, WHITE, BLUE, GREEN]);
}

/// The header of a row of `w` pixels that runs from the top, and what
/// follows it: colour masks or palette entries.
fn dib_row(w: i32, bpp: u16, packing: i32, used: i32, after: &[u32]) -> Vec<u8> {
    let mut bmi = ints(&[40, w, -1]);
    bmi.extend(1u16.to_le_bytes());
    bmi.extend(bpp.to_le_bytes());
    bmi.extend(ints(&[packing, 0, 0, 0, used, 0]));
    bmi.extend(after.iter().flat_map(|v| v.to_le_bytes()));
    bmi
}

/// What the row is, its header, its bits and the colours it should show.
type DibRow<'a> = (&'a str, Vec<u8>, &'a [u8], &'a [[u8; 3]]);

#[test]
fn dibs_of_every_depth_decode_to_the_right_pixels() {
    let palette = [0, 0x00ff_0000, 0xff00, 0xff];
    let (plain, masked) = (0, 3);
    let rows: [DibRow; 9] = [
        (
            "1 bit",
            dib_row(3, 1, plain, 0, &palette[..2]),
            &[0b1010_0000, 0, 0, 0],
            &[RED, BLACK, RED],
        ),
        (
            "4 bits, with a colour the palette doesn't have",
            dib_row(4, 4, plain, 4, &palette),
            &[0x12, 0x3f, 0, 0],
            &[RED, GREEN, BLUE, BLACK],
        ),
        (
            "8 bits",
            dib_row(3, 8, plain, 4, &palette),
            &[3, 1, 2, 0],
            &[BLUE, RED, GREEN],
        ),
        (
            "16 bits, five for each colour",
            dib_row(2, 16, plain, 0, &[]),
            &[0x00, 0x7c, 0xe0, 0x03],
            &[RED, GREEN],
        ),
        (
            "16 bits, six for green",
            dib_row(2, 16, masked, 0, &[0xf800, 0x07e0, 0x001f]),
            &[0xe0, 0x07, 0x1f, 0x00],
            &[GREEN, BLUE],
        ),
        (
            "24 bits",
            dib_row(1, 24, plain, 0, &[]),
            &[0, 255, 0, 0],
            &[GREEN],
        ),
        (
            "32 bits",
            dib_row(2, 32, plain, 0, &[]),
            &[0, 0, 255, 0, 255, 0, 0, 0],
            &[RED, BLUE],
        ),
        (
            "32 bits, red and blue swapped by the masks",
            dib_row(2, 32, masked, 0, &[0xff, 0xff00, 0x00ff_0000]),
            &[255, 0, 0, 0, 0, 0, 255, 0],
            &[RED, BLUE],
        ),
        (
            "8 bits after masks it doesn't use",
            dib_row(1, 8, masked, 2, &[1, 2, 3, 0xff00, 0x00ff_0000]),
            &[1, 0, 0, 0],
            &[RED],
        ),
    ];
    for (what, bmi, bits, want) in rows {
        let img = decode_dib(&bmi, bits).unwrap_or_else(|| panic!("{what}"));
        assert_eq!(pixels(&img), want, "{what}");
        // Older drawings keep the pixels right after the header.
        assert_eq!(packed_bits_offset(&bmi), Some(bmi.len()), "{what}");
    }
    let unused_palette = dib_row(1, 24, plain, 2, &palette[..2]);
    assert_eq!(packed_bits_offset(&unused_palette), Some(unused_palette.len()));
    let short = dib_row(3, 8, plain, 4, &palette);
    assert!(decode_dib(&short, &[3, 1, 2]).is_none(), "a row cut short");
}

#[test]
fn a_whole_picture_inside_a_dib_is_passed_on_as_it_is() {
    for (packing, mime) in [(4, "image/jpeg"), (5, "image/png")] {
        let img = decode_dib(&dib_row(7, 0, packing, 0, &[]), b"abc").unwrap();
        assert_eq!((img.w, img.h), (7, 1));
        assert_eq!(img.uri, format!("data:{mime};base64,YWJj"));
    }
}

#[test]
fn unknown_records_make_the_result_incomplete() {
    let r = convert(&[rec(120, &[0; 8]), rec(43, &ints(&[0, 0, 5, 5]))]);
    assert!(!r.complete);
    assert!(r.svg.contains("<path"));
}

#[test]
fn rejects_things_that_are_not_emf() {
    assert!(emf_to_svg(b"").is_none());
    assert!(emf_to_svg(&[0u8; 100]).is_none());
    assert!(emf_to_svg(b"GIF89a not an emf at all, just some text to pad it out......").is_none());
}

#[test]
fn truncated_and_corrupt_files_never_panic() {
    let full = emf(&[
        brush(1, 1),
        select(1),
        rec(43, &ints(&[0, 0, 5, 5])),
        rec(86, &{
            let mut b = ints(&[0, 0, 1, 1, 2]);
            b.extend([1, 0, 2, 0, 3, 0, 4, 0]);
            b
        }),
        rec(81, &ints(&[0; 20])),
    ]);
    for n in 0..full.len() {
        let _ = emf_to_svg(&full[..n]);
    }
    for i in 88..full.len() {
        let mut bad = full.clone();
        bad[i] = bad[i].wrapping_add(0x7f);
        let _ = emf_to_svg(&bad);
    }
    // huge counts
    let r = convert(&[rec(3, &ints(&[0, 0, 0, 0, i32::MAX]))]);
    assert!(!r.complete);
}

#[test]
fn arcs_pies_and_round_rects_draw() {
    let r = convert(&[
        rec(45, &ints(&[0, 0, 100, 100, 100, 50, 50, 0])),
        rec(47, &ints(&[0, 0, 100, 100, 100, 50, 50, 0])),
        rec(44, &ints(&[0, 0, 100, 60, 20, 20])),
    ]);
    assert!(r.complete);
    // GDI arcs run counter-clockwise from the start point to the end point
    assert!(r.svg.contains("M100 50A50 50 0 0 0 50 0"), "{}", r.svg);
    assert!(
        r.svg.contains("M50 50L100 50A50 50 0 0 0 50 0L50 50Z"),
        "{}",
        r.svg
    );
    assert!(r.svg.contains("M10 0L90 0C"), "{}", r.svg);
    // One that ends where it starts goes all the way round.
    let r = convert(&[rec(45, &ints(&[0, 0, 100, 100, 100, 50, 100, 50]))]);
    assert!(r.svg.contains("M100 50A50 50 0 0 0 0 50A50 50 0 0 0 100 50"), "{}", r.svg);
}

// ── WMF ──

fn wrec(func: u16, params: &[i16]) -> Vec<u8> {
    let mut v = ((params.len() + 3) as u32).to_le_bytes().to_vec();
    v.extend(func.to_le_bytes());
    for p in params {
        v.extend(p.to_le_bytes());
    }
    v
}

fn wmf(placeable: bool, records: &[Vec<u8>]) -> Vec<u8> {
    let mut out = Vec::new();
    if placeable {
        out.extend(0x9ac6_cdd7u32.to_le_bytes());
        out.extend(0u16.to_le_bytes());
        for v in [0i16, 0, 400, 200] {
            out.extend(v.to_le_bytes());
        }
        out.extend(1440u16.to_le_bytes());
        out.extend(0u32.to_le_bytes());
        out.extend(0u16.to_le_bytes());
    }
    out.extend([1, 0, 9, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    for r in records {
        out.extend_from_slice(r);
    }
    out.extend(wrec(0, &[]));
    out
}

#[test]
fn wmf_with_window_and_shapes() {
    let brush = wrec(0x02fc, &[0, 0x00ff, 0, 0]);
    let r = wmf_to_svg(&wmf(
        true,
        &[
            wrec(0x020c, &[100, 200]),
            wrec(0x020b, &[0, 0]),
            brush,
            wrec(0x012d, &[0]),
            wrec(0x041b, &[40, 60, 10, 20]),
            wrec(0x0324, &[3, 0, 0, 10, 0, 5, 8]),
        ],
    ))
    .unwrap();
    assert!(r.complete, "{}", r.svg);
    assert!(r.svg.contains("viewBox=\"0 0 200 100\""), "{}", r.svg);
    assert!(r.svg.contains("M20 10L60 10L60 40L20 40Z"), "{}", r.svg);
    assert!(r.svg.contains("fill=\"#ff0000\""), "{}", r.svg);
    assert!(r.svg.contains("M0 0L10 0L5 8Z"), "{}", r.svg);
}

#[test]
fn wmf_text_and_placeable_fallback() {
    let r = wmf_to_svg(&wmf(
        true,
        &[
            wrec(0x0209, &[0x0010, 0x0020]),
            wrec(0x0521, &[2, i16::from_le_bytes(*b"OK"), 30, 20]),
        ],
    ))
    .unwrap();
    assert!(r.svg.contains("viewBox=\"0 0 400 200\""), "{}", r.svg);
    assert!(r.svg.contains(">OK</text>"), "{}", r.svg);
    assert!(r.svg.contains("fill=\"#100020\""), "{}", r.svg);
    assert!(r.svg.contains("x=\"20\" y=\"30\""), "{}", r.svg);
}

#[test]
fn wmf_font_brings_its_strike_through() {
    // height, width, two angles, weight, then a byte each: italic,
    // underline, strike-through, character set
    let font = [-12, 0, 0, 0, 400, 0, 1, 0, 0];
    let r = wmf_to_svg(&wmf(
        true,
        &[
            wrec(0x02fb, &font),
            wrec(0x012d, &[0]),
            wrec(0x0521, &[2, i16::from_le_bytes(*b"OK"), 30, 20]),
        ],
    ))
    .unwrap();
    assert!(
        r.svg.contains("text-decoration=\"line-through\""),
        "{}",
        r.svg
    );
}

#[test]
fn wmf_polygons_in_one_record_each_close() {
    let corners = [0, 0, 10, 0, 5, 8, 20, 20, 40, 20, 40, 40, 20, 40];
    let mut params = vec![2, 3, 4];
    params.extend(corners);
    let r = wmf_to_svg(&wmf(true, &[wrec(0x0538, &params)])).unwrap();
    assert!(r.complete, "{}", r.svg);
    assert!(
        r.svg.contains("M0 0L10 0L5 8ZM20 20L40 20L40 40L20 40Z"),
        "{}",
        r.svg
    );
}

#[test]
fn wmf_unknown_record_is_incomplete_and_garbage_is_none() {
    let r = wmf_to_svg(&wmf(true, &[wrec(0x0aaa, &[1, 2])])).unwrap();
    assert!(!r.complete);
    assert!(wmf_to_svg(b"").is_none());
    assert!(wmf_to_svg(&[1; 64]).is_none());
    let full = wmf(true, &[wrec(0x0324, &[3, 0, 0, 10, 0, 5, 8])]);
    for n in 0..full.len() {
        let _ = wmf_to_svg(&full[..n]);
    }
}

#[test]
fn wmf_without_a_window_or_header_has_no_size() {
    assert!(wmf_to_svg(&wmf(false, &[wrec(0x041b, &[4, 4, 0, 0])])).is_none());
}

#[test]
fn wmf_with_a_window_of_no_size_takes_the_size_in_its_header() {
    let r = wmf_to_svg(&wmf(
        true,
        &[
            wrec(0x020c, &[0, 0]),
            wrec(0x0324, &[3, 0, 0, 10, 0, 5, 8]),
        ],
    ))
    .unwrap();
    assert!(r.svg.contains("viewBox=\"0 0 400 200\""), "{}", r.svg);
}

#[test]
fn wmf_shapes_that_cross_themselves_are_filled_as_the_file_asks() {
    for (mode, alternate) in [(1, true), (2, false)] {
        let r = wmf_to_svg(&wmf(
            true,
            &[
                wrec(0x0106, &[mode]),
                wrec(0x02fc, &[0, 0x00ff, 0, 0]),
                wrec(0x012d, &[0]),
                wrec(0x0324, &[3, 0, 0, 10, 0, 5, 8]),
            ],
        ))
        .unwrap();
        assert_eq!(
            r.svg.contains("fill-rule=\"evenodd\""),
            alternate,
            "{}",
            r.svg
        );
    }
}

#[test]
fn words_turned_by_their_font_are_turned_about_where_they_start() {
    let shown = |tenths: i32| {
        let mut body = ints(&[0, 0, 100, 20, 1, 0, 0]);
        body.extend(ints(&[30, 40, 2, 76, 0, 0, 0, 0, 0, 0]));
        body.extend("Hi".encode_utf16().flat_map(u16::to_le_bytes));
        let mut font = ints(&[3, -20, 0, tenths, 0, 400]);
        font.resize(8 + 92, 0);
        convert(&[rec(82, &font), select(3), rec(84, &body)]).svg
    };
    let up = shown(900);
    assert!(up.contains("transform=\"rotate(-90 30 40)\""), "{up}");
    let level = shown(0);
    assert!(level.contains(">Hi</text>") && !level.contains("rotate("), "{level}");
}

#[test]
fn a_drawing_with_no_width_or_no_height_is_refused() {
    for (view, drawn) in [
        ((0.0, 0.0, 10.0, 10.0), true),
        ((0.0, 0.0, 0.0, 10.0), false),
        ((0.0, 0.0, 10.0, 0.0), false),
        ((0.0, 0.0, f64::NAN, 10.0), false),
        ((0.0, 0.0, 10.0, 2e7), false),
    ] {
        assert_eq!(Renderer::new(true).finish(view).is_some(), drawn, "{view:?}");
    }
}

#[test]
fn a_number_too_small_to_write_is_nought_without_a_sign() {
    for (v, written) in [(-0.001, "0"), (0.0, "0"), (-2.5, "-2.5"), (10.0, "10")] {
        assert_eq!(fmt(v), written, "{v}");
    }
}
