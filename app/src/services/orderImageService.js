import { supabase } from "../lib/supabase";

export async function uploadOrderImages(orderId, files, imageType = "Reference Image") {
  const { data: lastImage, error: orderError } = await supabase
    .from("customer_order_reference_images")
    .select("sort_order")
    .eq("customer_order_id", orderId)
    .order("sort_order", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (orderError) throw orderError;

  const startingSortOrder = Number(lastImage?.sort_order) || 0;
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const extension = file.name.split(".").pop();
    const stem = file.name.replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9-_]/g, "-");
    const path = `${orderId}/${Date.now()}-${index}-${stem}.${extension}`;
    const { error: uploadError } = await supabase.storage
      .from("order-reference-images")
      .upload(path, file, { cacheControl: "3600", upsert: false });
    if (uploadError) throw uploadError;

    const { data } = supabase.storage.from("order-reference-images").getPublicUrl(path);
    const { error: imageError } = await supabase
      .from("customer_order_reference_images")
      .insert({
        customer_order_id: orderId,
        image_url: data.publicUrl,
        caption: file.name,
        image_type: imageType,
        show_on_work_order: true,
        sort_order: startingSortOrder + index + 1,
      });
    if (imageError) throw imageError;
  }
}


export async function deleteOrderImage(image) {
  if (!image?.id) throw new Error("The selected image could not be identified.");

  const imageUrl = String(image.image_url || "");
  const marker = "/storage/v1/object/public/order-reference-images/";
  let storagePath = "";
  try {
    const parsedUrl = new URL(imageUrl);
    const markerIndex = parsedUrl.pathname.indexOf(marker);
    if (markerIndex >= 0) {
      storagePath = decodeURIComponent(parsedUrl.pathname.slice(markerIndex + marker.length));
    }
  } catch {
    // Older external image URLs may not map to this storage bucket.
  }

  if (storagePath) {
    const { error: storageError } = await supabase.storage
      .from("order-reference-images")
      .remove([storagePath]);
    if (storageError) throw storageError;
  }

  const { error } = await supabase
    .from("customer_order_reference_images")
    .delete()
    .eq("id", image.id);
  if (error) throw error;
}
