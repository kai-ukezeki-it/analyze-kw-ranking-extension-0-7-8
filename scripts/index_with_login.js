"use strict";

// Keep existing utility functions and configurations
function getUserInfo() {
  return new Promise(function (e, n) {
    $.ajax({
      type: "POST",
      url: URL_CONFIG.GETUSERINFO,
      contentType: "application/json",
      data: JSON.stringify({ version: 24 }),
      success: function (n) {
        e(n);
      },
      error: function (e) {
        n(1);
      },
    });
  });
}

function updateUserBox() {
  getUserInfo()
    .then(function (e) {
      localStorage.setItem("amz_isSubscriber", e.isSubscriber ? "1" : "-1");
      $(".amz_notSubscribe_table_data").hide();
      if (e.isSubscriber) {
        $(".btn-amz-upgrade").hide();
        $("#check-sponsored").attr("disabled", !1);
        $("#check-sponsored").attr("checked", !1);
        $(".tips-unlogin-box").hide();
        $(".tips-login-unsubscriber-box").hide();
        $(".tips-login-subscriber-box").show();
      } else {
        $(".btn-amz-upgrade").show();
        $("#check-sponsored").attr("disabled", "disabled");
        $("#check-sponsored").attr("checked", !1);
        $(".tips-unlogin-box").hide();
        $(".tips-login-unsubscriber-box").show();
        $(".tips-login-subscriber-box").hide();
      }
      localStorage.setItem("kw_status", e.status);
      $("#userinfo-box #userinfo-box-username").text(e.username);
      $("#userinfo-box").css("display", "inline-block");
      $("#login-box").hide();
      if (1 !== e.status) $("#pay-btn").show();
    })
    .catch(function (e) {
      $(".btn-amz-upgrade").hide();
      $("#check-sponsored").attr("disabled", "disabled");
      $("#check-sponsored").attr("checked", !1);
      $("#userinfo-box").hide();
      $("#login-box").css("display", "inline-block");
      $(".tips-unlogin-box").show();
      $(".tips-login-unsubscriber-box").hide();
      $(".tips-login-subscriber-box").hide();
    });
}

function login(e) {
  return new Promise(function (n, t) {
    $.ajax({
      type: "POST",
      url: URL_CONFIG.LOGIN,
      contentType: "application/json",
      data: JSON.stringify(e),
      success: function (e) {
        n(e);
      },
      error: function (e) {
        t(1);
      },
    });
  });
}

function loginInGoogle(e) {
  return new Promise(function (n, t) {
    $.ajax({
      type: "POST",
      url: URL_CONFIG.LOGININGOOGLE,
      contentType: "application/json",
      data: JSON.stringify(e),
      success: function (e) {
        n(e);
      },
      error: function (e) {
        t(1);
      },
    });
  });
}

function logout() {
  return new Promise(function (e, n) {
    $.ajax({
      type: "POST",
      url: URL_CONFIG.LOGOUT,
      contentType: "application/json",
      success: function (n) {
        e(n);
      },
      error: function (e) {
        n(1);
      },
    });
  });
}

// Configuration
var BASE_SERVER = "https://amzdatastudio.com",
  BASE_API_SERVER = "https://amzdatastudio.com",
  URL_CONFIG = {
    LOGIN: BASE_API_SERVER + "/api/user/login",
    LOGININGOOGLE: BASE_API_SERVER + "/api/user/loginByGoogleInChromeExtension",
    LOGOUT: BASE_API_SERVER + "/api/user/logout",
    GETUSERINFO: BASE_API_SERVER + "/api/chrome-extension-kw-index/userinfo",
    SEARCHVOLUME: BASE_API_SERVER + "/api/chrome-extension-kw-index/search-volume",
    ADSINFO: BASE_API_SERVER + "/api/chrome-extension-kw-index/ads-info",
    ADSINFO2: BASE_API_SERVER + "/api/chrome-extension-kw-index/ads-info2",
  },
  GLOBAL_CONFIG = {
    currentProcessId: 0,
    ajaxList: [],
  };

// Get ASIN variations (parent and child ASINs)
function getAsinVariations(asin, country) {
  return new Promise(function (resolve, reject) {
    if (!asin || asin.length === 0) {
      resolve([]);
      return;
    }
    $.ajax({
      type: "GET",
      url: "https://www.amazon." + country + "/dp/" + encodeURIComponent(asin),
      success: function (response) {
        var variations = [];
        try {
          // Try to get dimension variations
          var dimensionMatch = response.match(/dimensionToAsinMap" :(.*)\n/);
          if (dimensionMatch) {
            var dimensionMap = dimensionMatch[1].split("}")[0] + "}";
            var parsed = JSON.parse(dimensionMap);
            variations = Object.values(parsed);
          }
          
          // Try to get parent ASIN
          var parentMatch = response.match(/parentAsin" : "(.*)",\n/);
          if (parentMatch && parentMatch[1]) {
            variations.push(parentMatch[1]);
          }
        } catch (e) {
          // Ignore parsing errors
        }
        
        // Always include the original ASIN
        variations.push(asin);
        
        // Remove duplicates
        var unique = variations.filter(function(v, i, a) {
          return a.indexOf(v) === i;
        });
        
        resolve(unique);
      },
      error: function (e) {
        // Return error message in results
        resolve(["ERROR"]);
      }
    });
  });
}

// Get rank for a keyword
function getRankForKeyword(asinVariations, keyword, country, maxPages, checkVariations) {
  maxPages = maxPages || 20;
  
  return new Promise(function(resolve) {
    if (asinVariations[0] === "ERROR") {
      resolve("ASIN取得エラー");
      return;
    }
    
    // Use only the first ASIN if not checking variations
    var asinsToCheck = checkVariations ? asinVariations : [asinVariations[asinVariations.length - 1]];
    
    function searchPage(page, totalPosition) {
      $.ajax({
        type: "GET",
        url: "https://www.amazon." + country + "/s/",
        data: "field-keywords=" + encodeURIComponent(keyword) + "&page=" + page,
        success: function(response) {
          var $html = $($.parseHTML(response));
          var position = 0;
          var found = false;
          var foundAsin = null;
          
          // Find all product results
          var results = $html.find("[data-component-type='s-search-result']").get()
            .filter(function(el) {
              // Filter out sponsored products and special sections
              return $(el).find(".s-sponsored-header").length === 0 &&
                     !$(el).text().toLowerCase().match(/Sponsored|スポンサー/gi);
            });
          
          // Check each result
          results.forEach(function(el) {
            position++;
            var resultAsin = $(el).attr("data-asin");
            if (asinsToCheck.includes(resultAsin)) {
              found = true;
              foundAsin = resultAsin;
            }
          });
          
          if (found) {
            var finalPosition = totalPosition + position;
            resolve(finalPosition.toString());
          } else if (page >= maxPages) {
            resolve("Not in top 300");
          } else {
            // Check next page
            searchPage(page + 1, totalPosition + results.length);
          }
        },
        error: function() {
          resolve("Error");
        }
      });
    }
    
    searchPage(1, 0);
  });
}

// Main processing function
function processMultipleAsins() {
  var progressBar = $("#progress-bar");
  var progressText = $("#progress-bar-text");
  
  getUserInfo().then(function(userInfo) {
    // Parse ASINs
    var asinInput = $("#asin").val().trim();
    var asinList = [];
    try {
      asinList = JSON.parse(asinInput);
      if (!Array.isArray(asinList)) {
        throw new Error("Not an array");
      }
    } catch (err) {
      // Treat as newline-separated list
      asinList = asinInput.split(/\n/).map(function(a) {
        return a.trim();
      }).filter(function(a) {
        return a.length > 0;
      });
    }
    
    // Parse Keywords  
    var kwInput = $("#keywords").val().trim();
    var kwList = [];
    try {
      kwList = JSON.parse(kwInput);
      if (!Array.isArray(kwList) || (kwList.length > 0 && !Array.isArray(kwList[0]))) {
        throw new Error("Not a 2D array");
      }
    } catch (err) {
      alert("Keywords must be entered as a 2D array in JSON format. Example: [[\"keyword1\",\"keyword2\"],[\"keyword3\",\"keyword4\"]]");
      $("#search-btn").prop("disabled", false);
      $("#search-btn").html("Check Ranking");
      return;
    }
    
    // Validate input
    if (asinList.length === 0 || kwList.length === 0) {
      alert("Please enter both ASINs and Keywords");
      $("#search-btn").prop("disabled", false);
      $("#search-btn").html("Check Ranking");
      return;
    }
    
    if (asinList.length !== kwList.length) {
      alert("Number of ASIN groups must match number of keyword groups");
      $("#search-btn").prop("disabled", false);
      $("#search-btn").html("Check Ranking");
      return;
    }
    
    // Check subscriber limits
    var totalKeywords = kwList.reduce(function(sum, kws) {
      return sum + kws.length;
    }, 0);
    
    if (!userInfo.isSubscriber && totalKeywords > 200) {
      alert("Please don't put more than 200 keywords total. NO LIMIT with Pro Version");
      $("#search-btn").prop("disabled", false);
      $("#search-btn").html("Check Ranking");
      return;
    }
    
    // Start processing
    $("#search-btn").prop("disabled", true);
    $("#search-btn").html("Processing...");
    progressText.html("0%");
    progressBar.width("0%");
    
    var country = $("#country").val();
    var checkVariations = $("#check-rank").is(":checked");
    var allResults = [];
    var currentAsinIndex = 0;
    
    // Process each ASIN with its keywords
    function processNextAsin() {
      if (currentAsinIndex >= asinList.length) {
        // All done
        displayResults(allResults);
        $("#search-btn").prop("disabled", false);
        $("#search-btn").html("Check Ranking");
        progressText.html("Finished!");
        progressBar.width("100%");
        return;
      }
      
      var currentAsin = asinList[currentAsinIndex];
      var currentKeywords = kwList[currentAsinIndex];
      
      // Get ASIN variations
      getAsinVariations(currentAsin, country).then(function(variations) {
        var keywordPromises = currentKeywords.map(function(keyword) {
          return getRankForKeyword(variations, keyword, country, 15, checkVariations);
        });
        
        Promise.all(keywordPromises).then(function(ranks) {
          // Add results for this ASIN
          for (var i = 0; i < currentKeywords.length; i++) {
            allResults.push([
              currentAsin,
              currentKeywords[i],
              ranks[i]
            ]);
          }
          
          // Process next ASIN
          currentAsinIndex++;
          
          // Update progress after completing current ASIN
          var progress = Math.round((currentAsinIndex / asinList.length) * 100);
          progressText.html(progress + "%");
          progressBar.width(progress + "%");
          
          processNextAsin();
        });
      });
    }
    
    processNextAsin();
  }).catch(function() {
    alert("Please login first");
    $("#search-btn").prop("disabled", false);
    $("#search-btn").html("Check Ranking");
  });
}

// Display results in table
function displayResults(results) {
  var table = $("#datatable").DataTable({
    destroy: true,
    dom: "Bfrtip",
    buttons: [
      { extend: "excelHtml5", title: "Keyword_Rankings" },
      { extend: "csvHtml5", title: "Keyword_Rankings" }
    ],
    data: results,
    columns: [
      { title: "Ranked ASIN" },
      { title: "Keyword" },
      { title: "Rank" }
    ],
    paging: false,
    ordering: true,
    order: [[0, 'asc'], [2, 'asc']]
  });
}

// Initialize on document ready
$(document).ready(function() {
  // Update user box
  updateUserBox();
  
  // Load ads
  $.ajax({
    type: "GET",
    url: URL_CONFIG.ADSINFO,
    success: function(e) {
      // Handle ads if needed
    }
  });
  
  // Setup event handlers
  $("#google-login").click(function() {
    chrome.identity.getAuthToken({ interactive: true }, function(token) {
      if (chrome.runtime.lastError) {
        return;
      }
      loginInGoogle({ access_token: token }).then(function(result) {
        if (result.result === "error") {
          alert(result.message);
        } else {
          updateUserBox();
          $("#loginModal").modal("hide");
        }
      }).catch(function() {
        alert("Login failed");
      });
    });
  });
  
  $("#logout-btn").click(function() {
    logout().then(function() {
      updateUserBox();
                    });
                  });
  
  $("#login-btn").click(function() {
    if ($("#form-username").val().length > 0 && $("#form-password").val().length > 0) {
      login({
        username: $("#form-username").val(),
        password: $("#form-password").val()
      }).then(function(result) {
        if (result.result === "error") {
          alert(result.message);
        } else {
        updateUserBox();
          $("#loginModal").modal("hide");
        }
      }).catch(function() {
        alert("Login failed: Wrong Username or Password");
      });
    } else {
      alert("Invalid Username or Password");
    }
  });
  
  $("#reset-btn").click(function() {
    $("#asin").val("");
    $("#keywords").val("");
    $("#progress-bar-text").html("0%");
    $("#progress-bar").width("0%");
  });
  
  $("#search-btn").click(function() {
    processMultipleAsins();
  });
  
  $("#cancel-btn").click(function() {
    // Cancel current processing
    GLOBAL_CONFIG.ajaxList.forEach(function(ajax) {
      ajax.abort();
    });
    GLOBAL_CONFIG.ajaxList = [];
    $("#search-btn").prop("disabled", false);
    $("#search-btn").html("Check Ranking");
    $("#progress-bar").css("backgroundColor", "red");
  });
  
  // Initialize tooltips
  $('[data-toggle="tooltip"]').tooltip();
});
