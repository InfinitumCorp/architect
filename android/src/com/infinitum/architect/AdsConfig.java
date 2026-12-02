package com.infinitum.architect;

import android.content.Context;
import android.content.pm.ApplicationInfo;

/**
 * AdMob identifiers for Architect Android (package com.infinitum.architect).
 *
 * The Google Mobile Ads SDK and the User Messaging Platform (UMP) are Gradle dependencies
 * (build.gradle.kts). {@link Ads} asks for UMP consent, then loads an adaptive banner into a
 * collapsing slot under the existing screens. The slot is GONE, so the screens look exactly as
 * before, when {@link #ADS_ENABLED} is false, consent is refused, or the ad fails to load.
 *
 * The real AdMob App ID is in AndroidManifest.xml (com.google.android.gms.ads.APPLICATION_ID)
 * and is repeated here as {@link #APP_ID}. {@link #ADS_ENABLED} is the single switch.
 */
public final class AdsConfig {
    private AdsConfig() {}

    /**
     * Ads are on. Debuggable builds request Google's TEST units only; release builds request
     * Architect's own banner unit. Nothing shows until UMP consent allows ad requests and a
     * banner actually loads, so the screens are unchanged otherwise.
     */
    public static final boolean ADS_ENABLED = true;

    public static final String APP_ID = "ca-app-pub-7308175971826620~4710486258";
    /** Google's official TEST banner unit. */
    public static final String TEST_BANNER = "ca-app-pub-3940256099942544/6300978111";
    /** Architect's real banner unit. */
    public static final String RELEASE_BANNER = "ca-app-pub-7308175971826620/3016316548";
    /**
     * TEST ONLY: Google's official test interstitial unit. Architect has no interstitial unit of its
     * own yet, so release builds never show an interstitial ({@link #interstitialUnit} returns null).
     */
    public static final String TEST_INTERSTITIAL = "ca-app-pub-3940256099942544/1033173712";

    static boolean debuggable(Context ctx) {
        return (ctx.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    /** Google's test unit in debuggable builds; the real unit in release builds. */
    public static String bannerUnit(Context ctx) {
        return debuggable(ctx) ? TEST_BANNER : RELEASE_BANNER;
    }

    /** The TEST interstitial in debuggable builds; null (none) in release until a real unit exists. */
    public static String interstitialUnit(Context ctx) {
        return debuggable(ctx) ? TEST_INTERSTITIAL : null;
    }
}
