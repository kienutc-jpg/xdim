import React, { useRef } from 'react';

function FileUploadButton({
  label = 'Upload File',
  accept = '.pdf',
  multiple = false,
  onUpload = () => {},
  disabled = false,
  variant = 'primary'
}) {
  const inputRef = useRef(null);

  const handleChange = async (event) => {
    const files = event.target.files;
    if (!files) return;

    onUpload(Array.from(files));
    // Reset input so same file can be uploaded again
    if (inputRef.current) inputRef.current.value = '';
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        onChange={handleChange}
        className="hidden"
        disabled={disabled}
      />
      <button
        onClick={() => inputRef.current?.click()}
        disabled={disabled}
        className={`px-4 py-2 rounded font-medium transition-colors ${
          variant === 'primary'
            ? 'bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50'
            : variant === 'secondary'
            ? 'bg-gray-200 text-gray-900 hover:bg-gray-300 disabled:opacity-50'
            : 'bg-green-600 text-white hover:bg-green-700 disabled:opacity-50'
        }`}
      >
        {label}
      </button>
    </>
  );
}

export default FileUploadButton;
