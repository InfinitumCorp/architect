package com.infinitum.architect;

import android.app.Activity;
import android.graphics.Color;
import android.util.DisplayMetrics;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;

import com.google.android.gms.ads.AdListener;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.AdSize;
import com.google.android.gms.ads.AdView;
import com.google.android.gms.ads.LoadAdError;
import com.google.android.gms.ads.MobileAds;
import com.google.android.gms.ads.FullScreenContentCallback;
import com.google.android.gms.ads.interstitial.InterstitialAd;
import com.google.android.gms.ads.interstitial.InterstitialAdLoadCallback;
import com.google.android.ump.ConsentInformation;
import com.google.android.ump.ConsentRequestParameters;
import com.google.android.ump.UserMessagingPlatform;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * AdMob for Architect: UMP consent first, then one adaptive banner in a collapsing slot under the
 * existing screens. The slot starts GONE and only becomes visible once a banner has actually loaded,
 * so with ads off, consent refused, or no fill, the app looks exactly as it did without ads.
 */
final class Ads {
    private final Activity activity;
    private final FrameLayout slot;
    private final AtomicBoolean started = new AtomicBoolean(false);
    private AdView banner;
    private InterstitialAd interstitial;
    private long lastInterstitialShownMs = 0L;
    /** Never show interstitials more often than this. */
    private static final long INTERSTITIAL_COOLDOWN_MS = 3 * 60 * 1000L;
    /** Grey plate behind the banner. No brand hue. */
    private static final int BANNER_BG = Color.parseColor("#eceff3");

    Ads(Activity activity, FrameLayout slot) {
        this.activity = activity;
        this.slot = slot;
        slot.setVisibility(View.GONE);
    }

    /** True when this build may show ads at all. */
    static boolean enabled() {
        return AdsConfig.ADS_ENABLED;
    }

    /** Ask for consent (UMP) and, when ads may be requested, load the banner. Safe to call more than once. */
    void start() {
        if (!enabled()) return;
        ConsentInformation consent = UserMessagingPlatform.getConsentInformation(activity);
        consent.requestConsentInfoUpdate(activity, new ConsentRequestParameters.Builder().build(),
            () -> UserMessagingPlatform.loadAndShowConsentFormIfRequired(activity, formError -> {
                if (consent.canRequestAds()) initAndLoad();
            }),
            requestError -> {
                // No consent answer this time; ads may still be allowed from an earlier answer.
                if (consent.canRequestAds()) initAndLoad();
            });
        // A consent answer from a previous launch lets ads load without waiting for the update.
        if (consent.canRequestAds()) initAndLoad();
    }

    private void initAndLoad() {
        if (!started.compareAndSet(false, true)) return;
        new Thread(() -> {
            MobileAds.initialize(activity, status -> {});
            activity.runOnUiThread(() -> { loadBanner(); loadInterstitial(); });
        }).start();
    }

    private void loadBanner() {
        if (activity.isFinishing() || activity.isDestroyed()) return;
        banner = new AdView(activity);
        banner.setAdUnitId(AdsConfig.bannerUnit(activity));
        banner.setAdSize(adaptiveSize());
        banner.setContentDescription("Advertisement");
        banner.setBackgroundColor(BANNER_BG);
        slot.setBackgroundColor(BANNER_BG);
        banner.setAdListener(new AdListener() {
            @Override
            public void onAdLoaded() {
                slot.setVisibility(View.VISIBLE);
            }

            @Override
            public void onAdFailedToLoad(LoadAdError error) {
                slot.setVisibility(View.GONE);
            }
        });
        slot.removeAllViews();
        slot.addView(banner, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
            android.view.Gravity.CENTER_HORIZONTAL));
        banner.loadAd(new AdRequest.Builder().build());
    }

    /**
     * Preload an interstitial. Only debuggable builds have a unit (Google's TEST interstitial);
     * release builds have none until Architect gets its own, so nothing loads there.
     */
    private void loadInterstitial() {
        String unit = AdsConfig.interstitialUnit(activity);
        if (unit == null || activity.isFinishing() || activity.isDestroyed()) return;
        InterstitialAd.load(activity, unit, new AdRequest.Builder().build(), new InterstitialAdLoadCallback() {
            @Override
            public void onAdLoaded(InterstitialAd ad) {
                interstitial = ad;
                ad.setFullScreenContentCallback(new FullScreenContentCallback() {
                    @Override
                    public void onAdDismissedFullScreenContent() {
                        interstitial = null;
                        loadInterstitial();
                    }

                    @Override
                    public void onAdFailedToShowFullScreenContent(com.google.android.gms.ads.AdError e) {
                        interstitial = null;
                    }
                });
            }

            @Override
            public void onAdFailedToLoad(LoadAdError error) {
                interstitial = null;
            }
        });
    }

    /** Show a loaded interstitial at a natural break (e.g. after a finished run), at most once per cooldown. */
    boolean showInterstitialIfReady() {
        if (interstitial == null || activity.isFinishing() || activity.isDestroyed()) return false;
        long now = System.currentTimeMillis();
        if (now - lastInterstitialShownMs < INTERSTITIAL_COOLDOWN_MS) return false;
        lastInterstitialShownMs = now;
        interstitial.show(activity);
        return true;
    }

    @SuppressWarnings("deprecation")
    private AdSize adaptiveSize() {
        DisplayMetrics m = activity.getResources().getDisplayMetrics();
        int widthDp = (int) (m.widthPixels / m.density);
        return AdSize.getCurrentOrientationAnchoredAdaptiveBannerAdSize(activity, widthDp);
    }

    void pause() {
        if (banner != null) banner.pause();
    }

    void resume() {
        if (banner != null) banner.resume();
    }

    void destroy() {
        if (banner != null) banner.destroy();
        banner = null;
        interstitial = null;
        slot.removeAllViews();
        slot.setVisibility(View.GONE);
    }
}
