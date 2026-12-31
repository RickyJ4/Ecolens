import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

class EcoTheme {
  // --- Updated to Organic Hex Values ---
  static const Color background = Color.fromARGB(
    255,
    19,
    18,
    18,
  ); // Deepest Forest Green (instead of black)
  static const Color forestGreen = Color(0xFF40916C); // Rich Leaf Green
  static const Color cyan = Color(
    0xFFB7E4C7,
  ); // Pale Mint/Sage (softer than neon)
  static const Color electricCyan = Color(0xFF95D5B2); // Soft Spring Growth
  static const Color neonEmerald = Color(0xFF74C69D); // Healthy Grass
  static const Color hazardRed = Color(
    0xFFBC4749,
  ); // Terracotta/Dry Soil (less "glitchy", more "fire/warning")
  static const Color starlight = Color(0xFFF8F9FA); // Bone/Off-white
  static const Color amber = Color(0xFFEE9B00); // Sunset Orange
  static const Color softWhite = Color(0xFFD8E2DC); // Misty Air white
  static const Color cardColor = Color.fromARGB(
    255,
    0,
    0,
    0,
  ); // Mossy Bark green

  // --- Organic Decoration (Softened Glass) ---
  static BoxDecoration glassDecoration = BoxDecoration(
    color: const Color(
      0xFF2D6A4F,
    ).withValues(alpha: 0.3), // Tinted with forest green
    borderRadius: BorderRadius.circular(24), // More rounded, organic corners
    border: Border.all(color: Colors.white.withValues(alpha: 0.08)),
  );

  static ThemeData get darkTheme {
    return ThemeData(
      brightness: Brightness.dark,
      scaffoldBackgroundColor: background,
      primaryColor: forestGreen,
      // Switching the default text to Montserrat or Inter for a cleaner, modern look
      textTheme: GoogleFonts.montserratTextTheme(
        ThemeData.dark().textTheme,
      ).apply(bodyColor: softWhite, displayColor: softWhite),
    );
  }
}

/// The three colours a hazard wears: [text] for words and icons on a light
/// surface, [fill] for marks and solid swatches, [tint] for the soft
/// background behind an icon or chip.
@immutable
class HazardTone {
  final String key; // EQ · FL · TC · VO · DR · WF · TS · AIR · OTHER
  final String label; // "Earthquake"
  final Color text;
  final Color fill;
  final Color tint;
  final IconData icon;

  const HazardTone({
    required this.key,
    required this.label,
    required this.text,
    required this.fill,
    required this.tint,
    required this.icon,
  });
}

/// ─────────────────────────────────────────────────────────────────
/// EcoLens design system — clean business.
/// One typeface (Plus Jakarta Sans), a leaf-green brand colour, a green accent
/// for links, white cards on a cool grey page, and colour that belongs
/// to hazards and alert levels. The class keeps its historical name
/// (EcoPaper) and helper names so every screen compiles unchanged.
/// ─────────────────────────────────────────────────────────────────
class EcoPaper {
  // ── Surfaces ──────────────────────────────────────────────────
  static const Color paper = Color(0xFFF4FAF0); // page background
  static const Color paperRaised = Color(0xFFFFFFFF); // cards, surfaces
  static const Color paperDeep = Color(0xFFE3F0DB); // tracks, wells
  static const Color page = paper;
  static const Color surface = paperRaised;
  static const Color track = paperDeep;

  // ── Text ──────────────────────────────────────────────────────
  static const Color ink = Color(0xFF1A2B1F); // primary text
  static const Color inkSoft = Color(0xFF4F6454); // secondary text
  static const Color inkFaint = Color(0xFF5C7062); // captions
  static const Color muted = inkSoft;
  static const Color soft = inkFaint;
  static const Color rule = Color(0xFFD2E2CB); // borders, dividers

  // ── Brand & interaction ───────────────────────────────────────
  /// Navy: brand, primary buttons, selected navigation. Kept under its
  /// old name so existing screens pick up the new brand colour.
  static const Color survey = Color(0xFF1F5B34);
  static const Color navy = survey;

  /// Teal: links and other interactive text.
  static const Color teal = Color(0xFF2B7A4B);
  static const Color tealTint = Color(0xFFE1F3D8);

  // ── Status colours (legacy names, retargeted) ─────────────────
  static const Color fire = Color(0xFFC2410C);
  static const Color fireDeep = Color(0xFFC92A2A);
  static const Color okGreen = Color(0xFF2F9E44);
  static const Color amber = Color(0xFFB35C00);

  // ── GDACS alert levels ────────────────────────────────────────
  static const Color alertRed = Color(0xFFC92A2A);
  static const Color alertOrange = Color(0xFFD9480F);
  static const Color alertGreen = Color(0xFF2F9E44);

  /// Colour for a GDACS alert level ("Red" / "Orange" / "Green").
  static Color alertColor(String level) {
    switch (level.trim().toLowerCase()) {
      case 'red':
        return alertRed;
      case 'orange':
        return alertOrange;
      case 'green':
        return alertGreen;
      default:
        return inkSoft;
    }
  }

  // ── Hazards ───────────────────────────────────────────────────
  static const HazardTone _fireTone = HazardTone(
    key: 'WF',
    label: 'Wildfire',
    text: Color(0xFFC2410C),
    fill: Color(0xFFE8590C),
    tint: Color(0xFFFFF0E6),
    icon: Icons.local_fire_department,
  );
  static const HazardTone _floodTone = HazardTone(
    key: 'FL',
    label: 'Flood',
    text: Color(0xFF1D5FD1),
    fill: Color(0xFF1C7ED6),
    tint: Color(0xFFE7F0FD),
    icon: Icons.flood,
  );
  static const HazardTone _quakeTone = HazardTone(
    key: 'EQ',
    label: 'Earthquake',
    text: Color(0xFF6741D9),
    fill: Color(0xFF7048E8),
    tint: Color(0xFFF0EBFD),
    icon: Icons.graphic_eq,
  );
  static const HazardTone _cycloneTone = HazardTone(
    key: 'TC',
    label: 'Tropical cyclone',
    text: Color(0xFF0B7285),
    fill: Color(0xFF1098AD),
    tint: Color(0xFFE3F4F7),
    icon: Icons.cyclone,
  );
  static const HazardTone _droughtTone = HazardTone(
    key: 'DR',
    label: 'Drought',
    text: Color(0xFFB35C00),
    fill: Color(0xFFF59F00),
    tint: Color(0xFFFFF4DB),
    icon: Icons.wb_sunny_outlined,
  );
  static const HazardTone _volcanoTone = HazardTone(
    key: 'VO',
    label: 'Volcano',
    text: Color(0xFFC92A2A),
    fill: Color(0xFFE03131),
    tint: Color(0xFFFFE3E3),
    icon: Icons.volcano,
  );
  static const HazardTone _tsunamiTone = HazardTone(
    key: 'TS',
    label: 'Tsunami',
    text: Color(0xFF1D5FD1),
    fill: Color(0xFF1C7ED6),
    tint: Color(0xFFE7F0FD),
    icon: Icons.tsunami,
  );
  static const HazardTone _airTone = HazardTone(
    key: 'AIR',
    label: 'Air quality',
    text: Color(0xFF495464),
    fill: Color(0xFF5C677D),
    tint: Color(0xFFEEF0F3),
    icon: Icons.air,
  );
  static const HazardTone _otherTone = HazardTone(
    key: 'OTHER',
    label: 'Alert',
    text: Color(0xFF1F5B34),
    fill: Color(0xFF1F5B34),
    tint: Color(0xFFE3F0DB),
    icon: Icons.public,
  );

  /// The hazard tone for a GDACS code (EQ, FL, TC, VO, DR, WF, TS) or a
  /// free-text type ("wildfire", "Tropical cyclone", "smoke" …).
  static HazardTone hazard(String type) {
    final t = type.trim().toLowerCase();
    switch (t) {
      case 'wf':
        return _fireTone;
      case 'fl':
        return _floodTone;
      case 'eq':
        return _quakeTone;
      case 'tc':
        return _cycloneTone;
      case 'dr':
        return _droughtTone;
      case 'vo':
        return _volcanoTone;
      case 'ts':
        return _tsunamiTone;
    }
    if (t.contains('fire') || t.contains('wild')) return _fireTone;
    if (t.contains('tsunami')) return _tsunamiTone;
    if (t.contains('flood')) return _floodTone;
    if (t.contains('quake') || t.contains('seism')) return _quakeTone;
    if (t.contains('cyclone') ||
        t.contains('storm') ||
        t.contains('hurricane') ||
        t.contains('typhoon')) {
      return _cycloneTone;
    }
    if (t.contains('drought')) return _droughtTone;
    if (t.contains('volcan')) return _volcanoTone;
    if (t.contains('air') || t.contains('smoke')) return _airTone;
    return _otherTone;
  }

  /// Text-on-light colour for a hazard type.
  static Color hazardColor(String type) => hazard(type).text;

  // ── Typography ────────────────────────────────────────────────
  // Plus Jakarta Sans everywhere. Figures use tabular numerals.
  static const List<FontFeature> tabular = [FontFeature.tabularFigures()];

  static TextStyle sans({
    double size = 15,
    FontWeight weight = FontWeight.w400,
    Color color = ink,
    double? height,
    double? letterSpacing,
  }) =>
      GoogleFonts.plusJakartaSans(
        fontSize: size,
        fontWeight: weight,
        color: color,
        height: height,
        letterSpacing: letterSpacing,
      );

  /// Page title — 30–34 / 800, tight tracking.
  static TextStyle title({double size = 32, Color color = ink}) =>
      GoogleFonts.plusJakartaSans(
        fontSize: size,
        fontWeight: FontWeight.w800,
        color: color,
        height: 1.15,
        letterSpacing: -0.5,
      );

  /// Section heading — 20–22 / 800.
  static TextStyle heading({double size = 21, Color color = ink}) =>
      GoogleFonts.plusJakartaSans(
        fontSize: size,
        fontWeight: FontWeight.w800,
        color: color,
        height: 1.25,
        letterSpacing: -0.3,
      );

  /// Headlines — card headline 17–19 / 700.
  static TextStyle headline({double size = 18, Color color = ink}) =>
      GoogleFonts.plusJakartaSans(
        fontSize: size,
        fontWeight: FontWeight.w700,
        color: color,
        height: 1.3,
        letterSpacing: size >= 24 ? -0.4 : -0.2,
      );

  /// Standfirst / dek — medium weight, muted, never italic.
  static TextStyle deck({double size = 15, Color color = inkSoft}) =>
      GoogleFonts.plusJakartaSans(
        fontSize: size,
        fontWeight: FontWeight.w500,
        color: color,
        height: 1.5,
      );

  /// Body copy — 15–16 / 400, line-height 1.55.
  static TextStyle body({double size = 15, Color color = ink}) =>
      GoogleFonts.plusJakartaSans(
        fontSize: size,
        fontWeight: FontWeight.w400,
        color: color,
        height: 1.55,
      );

  /// Labels — 12 / 700, uppercase text, tracking 0.6.
  static TextStyle label({double size = 11, Color color = inkFaint}) =>
      GoogleFonts.plusJakartaSans(
        fontSize: size,
        fontWeight: FontWeight.w700,
        color: color,
        letterSpacing: 0.6,
      );

  /// Captions — 12.5 / 500, soft.
  static TextStyle caption({double size = 12.5, Color color = inkFaint}) =>
      GoogleFonts.plusJakartaSans(
        fontSize: size,
        fontWeight: FontWeight.w500,
        color: color,
        height: 1.45,
      );

  /// Figures — sans with tabular numerals (no monospace on screen).
  static TextStyle data({double size = 13, Color color = ink}) =>
      GoogleFonts.plusJakartaSans(
        fontSize: size,
        fontWeight: FontWeight.w600,
        color: color,
        fontFeatures: tabular,
      );

  /// Link text — teal, bold.
  static TextStyle link({double size = 14}) => GoogleFonts.plusJakartaSans(
        fontSize: size,
        fontWeight: FontWeight.w700,
        color: teal,
      );

  // ── Shape ─────────────────────────────────────────────────────
  static const double radius = 14;
  static const double buttonRadius = 10;
  static final BorderRadius cardRadius = BorderRadius.circular(radius);

  static const List<BoxShadow> shadow = [
    BoxShadow(color: Color(0x121F5B34), blurRadius: 24, offset: Offset(0, 6)),
  ];

  /// Raised card: white, radius 14, hairline border and a soft shadow.
  static BoxDecoration card = BoxDecoration(
    color: paperRaised,
    borderRadius: BorderRadius.circular(radius),
    border: Border.all(color: rule),
    boxShadow: shadow,
  );

  /// Inset well: track colour, no shadow.
  static BoxDecoration well = BoxDecoration(
    color: paperDeep,
    borderRadius: BorderRadius.circular(10),
  );

  /// Flat card: white, radius 14, hairline border, no shadow.
  static BoxDecoration flat = BoxDecoration(
    color: paperRaised,
    borderRadius: BorderRadius.circular(radius),
    border: Border.all(color: rule),
  );

  /// A thin divider.
  static const Divider hairline =
      Divider(color: rule, height: 1, thickness: 1);

  /// The wordmark: "Eco" in 600 + "Lens" in 800, navy.
  static Widget wordmark({double size = 20, Color color = navy}) {
    return Text.rich(
      TextSpan(
        children: [
          TextSpan(
            text: 'Eco',
            style: GoogleFonts.plusJakartaSans(
              fontSize: size,
              fontWeight: FontWeight.w600,
              color: color,
              letterSpacing: -0.3,
            ),
          ),
          TextSpan(
            text: 'Eyes',
            style: GoogleFonts.plusJakartaSans(
              fontSize: size,
              fontWeight: FontWeight.w800,
              color: color,
              letterSpacing: -0.3,
            ),
          ),
        ],
      ),
    );
  }

  /// App-wide light theme.
  static ThemeData get theme {
    final base = ThemeData(
      brightness: Brightness.light,
      useMaterial3: true,
      scaffoldBackgroundColor: paper,
      primaryColor: navy,
      colorScheme: const ColorScheme.light(
        primary: navy,
        onPrimary: paperRaised,
        secondary: teal,
        onSecondary: paperRaised,
        surface: paperRaised,
        onSurface: ink,
        surfaceContainerHighest: paperDeep,
        outline: rule,
        outlineVariant: rule,
        error: alertRed,
      ),
      dividerColor: rule,
      canvasColor: paper,
      cardColor: paperRaised,
      splashFactory: InkRipple.splashFactory,
    );
    final text = GoogleFonts.plusJakartaSansTextTheme(base.textTheme)
        .apply(bodyColor: ink, displayColor: ink);
    final buttonShape = RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(buttonRadius),
    );
    final buttonText = GoogleFonts.plusJakartaSans(
      fontSize: 14,
      fontWeight: FontWeight.w700,
    );
    return base.copyWith(
      textTheme: text,
      primaryTextTheme: text,
      dividerTheme: const DividerThemeData(color: rule, thickness: 1, space: 1),
      appBarTheme: AppBarTheme(
        backgroundColor: paperRaised,
        surfaceTintColor: Colors.transparent,
        foregroundColor: ink,
        elevation: 0,
        scrolledUnderElevation: 0,
        centerTitle: true,
        shape: const Border(bottom: BorderSide(color: rule)),
        titleTextStyle: GoogleFonts.plusJakartaSans(
          fontSize: 17,
          fontWeight: FontWeight.w800,
          color: ink,
        ),
        iconTheme: const IconThemeData(color: ink),
      ),
      bottomNavigationBarTheme: BottomNavigationBarThemeData(
        backgroundColor: paperRaised,
        selectedItemColor: navy,
        unselectedItemColor: inkFaint,
        type: BottomNavigationBarType.fixed,
        elevation: 0,
        selectedLabelStyle: GoogleFonts.plusJakartaSans(
          fontSize: 12,
          fontWeight: FontWeight.w700,
        ),
        unselectedLabelStyle: GoogleFonts.plusJakartaSans(
          fontSize: 12,
          fontWeight: FontWeight.w500,
        ),
      ),
      cardTheme: CardThemeData(
        color: paperRaised,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(radius),
          side: const BorderSide(color: rule),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: navy,
          foregroundColor: paperRaised,
          elevation: 0,
          shape: buttonShape,
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
          textStyle: buttonText,
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: navy,
          foregroundColor: paperRaised,
          shape: buttonShape,
          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
          textStyle: buttonText,
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: navy,
          side: const BorderSide(color: rule),
          shape: buttonShape,
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
          textStyle: buttonText,
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: teal,
          shape: buttonShape,
          textStyle: buttonText,
        ),
      ),
      chipTheme: ChipThemeData(
        backgroundColor: paperRaised,
        selectedColor: navy,
        side: const BorderSide(color: rule),
        shape: const StadiumBorder(),
        labelStyle: GoogleFonts.plusJakartaSans(
          fontSize: 13,
          fontWeight: FontWeight.w600,
          color: ink,
        ),
      ),
      tabBarTheme: TabBarThemeData(
        labelColor: ink,
        unselectedLabelColor: inkSoft,
        indicatorColor: navy,
        dividerColor: rule,
        labelStyle: GoogleFonts.plusJakartaSans(
          fontSize: 14,
          fontWeight: FontWeight.w700,
        ),
        unselectedLabelStyle: GoogleFonts.plusJakartaSans(
          fontSize: 14,
          fontWeight: FontWeight.w600,
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: paperRaised,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(buttonRadius),
          borderSide: const BorderSide(color: rule),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(buttonRadius),
          borderSide: const BorderSide(color: rule),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(buttonRadius),
          borderSide: const BorderSide(color: navy, width: 1.5),
        ),
      ),
      progressIndicatorTheme: const ProgressIndicatorThemeData(color: navy),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: ink,
        contentTextStyle:
            GoogleFonts.plusJakartaSans(color: paperRaised, fontSize: 14),
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(buttonRadius),
        ),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: paperRaised,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(radius),
          side: const BorderSide(color: rule),
        ),
      ),
      bottomSheetTheme: const BottomSheetThemeData(
        backgroundColor: paperRaised,
        surfaceTintColor: Colors.transparent,
      ),
      popupMenuTheme: PopupMenuThemeData(
        color: paperRaised,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(buttonRadius),
          side: const BorderSide(color: rule),
        ),
      ),
      drawerTheme: const DrawerThemeData(
        backgroundColor: paperRaised,
        surfaceTintColor: Colors.transparent,
      ),
    );
  }
}
